import { randomUUID } from 'node:crypto'
import { Op, UniqueConstraintError, type Transaction, type WhereOptions } from 'sequelize'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
  profileAt,
  ThirdPartyError,
  type TaxProfileInput,
  type TaxProfileVersion,
  type ThirdParty,
  type ThirdPartyData,
  type ThirdPartyRepository,
  type ThirdPartySearch,
  type ThirdPartyStatus
} from '../../domain/third-party'
import { SequelizeThirdPartyModel, SequelizeThirdPartyTaxProfileModel } from '../db/sequelize/models/sequelize-third-party.model'

const PARTY_ATTRIBUTES = [
  'id', 'kind', 'docType', 'docNumber', 'dv', 'name', 'tradeName', 'email', 'phone', 'address', 'municipalityCode',
  'contactName', 'paymentTermDays', 'isSupplier', 'isCustomer', 'notes', 'status', 'createdBy', 'createdAt', 'updatedAt'
]
const PROFILE_ATTRIBUTES = [
  'id', 'thirdPartyId', 'vatResponsible', 'incResponsible', 'largeTaxpayer', 'selfWithholder', 'simpleRegime',
  'invoicingObligation', 'validFrom', 'validTo', 'actorId', 'reason', 'createdAt'
]

type PartyRow = Record<string, unknown>

const bool = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true'
const iso = (value: unknown): string => new Date(value as string).toISOString()

const toProfile = (row: PartyRow): TaxProfileVersion => ({
  id: String(row.id),
  thirdPartyId: String(row.thirdPartyId),
  vatResponsible: bool(row.vatResponsible),
  incResponsible: bool(row.incResponsible),
  largeTaxpayer: bool(row.largeTaxpayer),
  selfWithholder: bool(row.selfWithholder),
  simpleRegime: bool(row.simpleRegime),
  invoicingObligation: bool(row.invoicingObligation),
  validFrom: String(row.validFrom),
  validTo: row.validTo == null ? null : String(row.validTo),
  actorId: String(row.actorId),
  reason: String(row.reason),
  createdAt: iso(row.createdAt)
})

const toParty = (row: PartyRow, currentProfile: TaxProfileVersion | null): ThirdParty => ({
  id: String(row.id),
  kind: row.kind as ThirdParty['kind'],
  docType: row.docType as ThirdParty['docType'],
  docNumber: String(row.docNumber),
  dv: (row.dv as string | null) ?? null,
  name: String(row.name),
  tradeName: (row.tradeName as string | null) ?? null,
  email: (row.email as string | null) ?? null,
  phone: (row.phone as string | null) ?? null,
  address: (row.address as string | null) ?? null,
  municipalityCode: (row.municipalityCode as string | null) ?? null,
  contactName: (row.contactName as string | null) ?? null,
  paymentTermDays: Number(row.paymentTermDays ?? 0),
  isSupplier: bool(row.isSupplier),
  isCustomer: bool(row.isCustomer),
  notes: (row.notes as string | null) ?? null,
  status: row.status as ThirdPartyStatus,
  createdBy: String(row.createdBy),
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  currentProfile
})

const duplicate = (error: unknown): never => {
  if (error instanceof UniqueConstraintError) {
    throw new ThirdPartyError('THIRD_PARTY_DUPLICATE', 'Ya existe un tercero con ese tipo y número de documento')
  }
  throw error
}

/**
 * Terceros por modelos Sequelize, dentro de la unidad de trabajo del comercio (cola de escritura de SQLite,
 * aislamiento de Postgres): las compras leerán el perfil del proveedor en su misma transacción.
 */
export class SequelizeThirdPartyRepository implements ThirdPartyRepository {
  private readonly schema: string
  private readonly unit: SequelizeCashRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
  }

  private get parties () { return SequelizeThirdPartyModel.schema(this.schema) }
  private get versions () { return SequelizeThirdPartyTaxProfileModel.schema(this.schema) }

  private async profilesOf (ids: string[], transaction: Transaction): Promise<Map<string, TaxProfileVersion[]>> {
    const byParty = new Map<string, TaxProfileVersion[]>()
    if (!ids.length) return byParty
    const rows = await this.versions.findAll({
      attributes: PROFILE_ATTRIBUTES, where: { thirdPartyId: { [Op.in]: ids } }, order: [['validFrom', 'ASC']], raw: true, transaction
    }) as unknown as PartyRow[]
    for (const row of rows) {
      const list = byParty.get(String(row.thirdPartyId)) ?? []
      list.push(toProfile(row))
      byParty.set(String(row.thirdPartyId), list)
    }
    return byParty
  }

  private async load (id: string, today: string, transaction: Transaction): Promise<ThirdParty | null> {
    const row = await this.parties.findOne({ attributes: PARTY_ATTRIBUTES, where: { id, idStore: this.storeId }, raw: true, transaction }) as unknown as PartyRow | null
    if (!row) return null
    const profiles = (await this.profilesOf([id], transaction)).get(id) ?? []
    return toParty(row, profileAt(profiles, today))
  }

  async search (filter: ThirdPartySearch, today: string): Promise<{ items: ThirdParty[], total: number }> {
    return await this.unit.read(async (_tx, transaction) => {
      const where: WhereOptions = { idStore: this.storeId, status: filter.status ?? 'ACTIVE' }
      if (filter.role === 'SUPPLIER') Object.assign(where, { isSupplier: true })
      if (filter.role === 'CUSTOMER') Object.assign(where, { isCustomer: true })
      const term = (filter.search ?? '').trim()
      if (term) {
        const like = connect().getDialect() === 'postgres' ? Op.iLike : Op.like
        const pattern = `%${term.replace(/[%_\\]/g, '')}%`
        Object.assign(where, { [Op.or]: [{ name: { [like]: pattern } }, { tradeName: { [like]: pattern } }, { docNumber: { [like]: pattern } }] })
      }
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
      const offset = Math.max(filter.offset ?? 0, 0)
      const { rows, count } = await this.parties.findAndCountAll({
        attributes: PARTY_ATTRIBUTES, where, order: [['name', 'ASC'], ['id', 'ASC']], limit, offset, raw: true, transaction
      }) as unknown as { rows: PartyRow[], count: number }
      const profiles = await this.profilesOf(rows.map(row => String(row.id)), transaction)
      return { items: rows.map(row => toParty(row, profileAt(profiles.get(String(row.id)) ?? [], today))), total: Number(count) }
    })
  }

  async findById (id: string, today: string): Promise<ThirdParty | null> {
    return await this.unit.read(async (_tx, transaction) => await this.load(id, today, transaction))
  }

  async create (data: ThirdPartyData, profile: TaxProfileInput, actorId: string, today: string): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const id = randomUUID()
      const at = new Date()
      try {
        await this.parties.create({ ...data, id, idStore: this.storeId, status: 'ACTIVE', createdBy: actorId, updatedBy: actorId, createdAt: at, updatedAt: at }, { transaction })
      } catch (error) { duplicate(error) }
      await this.versions.create({ ...profile, id: randomUUID(), idStore: this.storeId, thirdPartyId: id, validTo: null, actorId, createdAt: at }, { transaction })
      return await this.load(id, today, transaction) as ThirdParty
    })
  }

  async update (id: string, data: ThirdPartyData, actorId: string, today: string): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      try {
        const [changed] = await this.parties.update({ ...data, updatedBy: actorId, updatedAt: new Date() }, { where: { id, idStore: this.storeId }, transaction })
        if (!changed) throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe')
      } catch (error) { duplicate(error) }
      return await this.load(id, today, transaction) as ThirdParty
    })
  }

  async setStatus (id: string, status: ThirdPartyStatus, actorId: string, today: string): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const [changed] = await this.parties.update({ status, updatedBy: actorId, updatedAt: new Date() }, { where: { id, idStore: this.storeId }, transaction })
      if (!changed) throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe')
      return await this.load(id, today, transaction) as ThirdParty
    })
  }

  /**
   * Programa una versión nueva del perfil desde `validFrom`. Append-only: solo después de la última versión
   * (no se reescribe una vigencia que ya pudo usarse en una factura); la versión abierta se cierra en esa fecha.
   */
  async scheduleProfile (id: string, profile: TaxProfileInput, actorId: string): Promise<TaxProfileVersion[]> {
    return await this.unit.transaction(async (_tx, transaction) => {
      // Serializa las programaciones del tercero (FOR UPDATE en Postgres; SQLite ya escribe en serie).
      const party = await this.parties.findOne({ attributes: ['id'], where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, transaction })
      if (!party) throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe')
      const current = (await this.profilesOf([id], transaction)).get(id) ?? []
      const last = current[current.length - 1]
      if (last && profile.validFrom <= last.validFrom) {
        throw new ThirdPartyError('THIRD_PARTY_PROFILE_NOT_AFTER', `La nueva vigencia debe empezar después del ${last.validFrom}`)
      }
      await this.versions.update({ validTo: profile.validFrom }, { where: { thirdPartyId: id, validTo: null }, transaction })
      await this.versions.create({ ...profile, id: randomUUID(), idStore: this.storeId, thirdPartyId: id, validTo: null, actorId, createdAt: new Date() }, { transaction })
      return (await this.profilesOf([id], transaction)).get(id) ?? []
    })
  }

  async profiles (id: string): Promise<TaxProfileVersion[]> {
    return await this.unit.read(async (_tx, transaction) => (await this.profilesOf([id], transaction)).get(id) ?? [])
  }
}
