import { randomUUID } from 'node:crypto'

import { col, fn, type IncludeOptions, Op, type Transaction, UniqueConstraintError, where as sqlWhere, type WhereOptions } from 'sequelize'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { SequelizeSupplierInvoiceModel } from '@modules/purchases/infrastructure/db/sequelize/models/sequelize-supplier-invoice.models'
import { hasPending, type SupplierPending,supplierPending } from '@modules/purchases/infrastructure/supplier-pending'
import { foldedNameColumn, foldName } from '@shared/infrastructure/db/sequelize/name-search'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
  correctionReason,
  type TaxProfileInput,
  type TaxProfileVersion,
  type ThirdParty,
  type ThirdPartyData,
  ThirdPartyError,
  type ThirdPartyPage,
  type ThirdPartyRepository,
  type ThirdPartySearch,
  type ThirdPartyStatus
} from '../../domain/third-party'
import {
 displayNameOrder, SequelizeThirdPartyModel, SequelizeThirdPartyTaxProfileModel
} from '../db/sequelize/models/sequelize-third-party.model'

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

type PartyWithProfile = PartyRow & { taxProfiles: PartyRow | null }

const toParty = (row: PartyWithProfile): ThirdParty => ({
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
  currentProfile: row.taxProfiles?.id ? toProfile(row.taxProfiles) : null
})
const duplicate = (error: unknown): never => {
  if (error instanceof UniqueConstraintError) {
    throw new ThirdPartyError('THIRD_PARTY_DUPLICATE', 'Ya existe un tercero con ese tipo y número de documento')
  }
  throw error
}
/** Una línea para el comerciante; cada parte aparece solo si existe. Los importes, solo a quien puede ver compras o finanzas. */
const describePending = (pending: SupplierPending, showAmounts: boolean): string => [
  pending.openDocuments > 0 && (showAmounts ? `le debes ${pending.openBalance} en ${pending.openDocuments} documento(s)` : `tiene ${pending.openDocuments} documento(s) por pagar`),
  pending.advances !== '0.00' && (showAmounts ? `tiene ${pending.advances} de anticipos sin aplicar` : 'tiene anticipos sin aplicar'),
  pending.openOrders > 0 && `hay ${pending.openOrders} orden(es) de compra abiertas`,
  pending.uninvoicedReceipts > 0 && `hay ${pending.uninvoicedReceipts} recepción(es) sin factura`
].filter(Boolean).join('; ')

/**
 * Terceros por modelos Sequelize, dentro de la unidad de trabajo del comercio (cola de escritura de SQLite,
 * aislamiento de Postgres): las compras leerán el perfil del proveedor en su misma transacción.
 */
export class SequelizeThirdPartyRepository implements ThirdPartyRepository {
  private readonly schema: string

  private readonly unit: SequelizeCashRepository

  constructor (readonly storeId: string, unit?: SequelizeCashRepository, private readonly showAmounts = false) {
    this.schema = getTenantName(storeId)
    this.unit = unit ?? new SequelizeCashRepository(storeId)
  }

  private get parties () { return SequelizeThirdPartyModel.schema(this.schema) }

  private get versions () { return SequelizeThirdPartyTaxProfileModel.schema(this.schema) }

  private async profilesOf (id: string, transaction: Transaction): Promise<TaxProfileVersion[]> {
    const rows = await this.versions.findAll({
      attributes: PROFILE_ATTRIBUTES, where: { idStore: this.storeId, thirdPartyId: id }, order: [['validFrom', 'ASC']], raw: true, transaction
    }) as unknown as PartyRow[]

    return rows.map(toProfile)
  }

  /** Una sola vigencia por tercero en una fecha. El filtro tributario se aplica antes de paginar. */
  private currentProfile (today: string, taxFlag?: ThirdPartySearch['taxFlag']): IncludeOptions {
    const where: WhereOptions = {
      idStore: this.storeId,
      validFrom: { [Op.lte]: today },
      [Op.or]: [{ validTo: null }, { validTo: { [Op.gt]: today } }]
    }

    if (taxFlag === 'notVatResponsible') Object.assign(where, { vatResponsible: false })
    else if (taxFlag) Object.assign(where, { [taxFlag]: true })

    return {
      model: this.versions, as: 'taxProfiles', attributes: PROFILE_ATTRIBUTES,
      where, required: Boolean(taxFlag), duplicating: false
    }
  }

  private async load (id: string, today: string, transaction: Transaction): Promise<ThirdParty | null> {
    const row = await this.parties.findOne({
      attributes: PARTY_ATTRIBUTES, where: { id, idStore: this.storeId }, include: [this.currentProfile(today)],
      raw: true, nest: true, transaction
    }) as unknown as PartyWithProfile | null

    return row ? toParty(row) : null
  }

  private matches (term: string): WhereOptions {
    // Búsqueda literal: % y _ son parte de la razón social, no comodines de LIKE.
    const contains = connect().getDialect() === 'postgres' ? 'strpos' : 'instr'
    const folded = foldName(term)
    const document = term.replace(/[\s.]/g, '').toUpperCase()
    const matches: WhereOptions[] = [
      sqlWhere(fn(contains, foldedNameColumn(col('name')), folded), { [Op.gt]: 0 }),
      sqlWhere(fn(contains, foldedNameColumn(col('tradeName')), folded), { [Op.gt]: 0 })
    ]

    if (/^[A-Z0-9-]+$/.test(document)) {
      matches.push(sqlWhere(fn(contains, col('docNumber'), document), { [Op.gt]: 0 }))
      const nit = /^(\d+)-(\d)$/.exec(document)

      if (nit) matches.push({ docType: 'NIT', docNumber: nit[1], dv: nit[2] })
    }

    return { [Op.or]: matches }
  }

  async search (filter: ThirdPartySearch, today: string): Promise<ThirdPartyPage> {
    return await this.unit.read(async (_tx, transaction) => {
      const where: WhereOptions = { idStore: this.storeId }

      if (filter.role === 'SUPPLIER') Object.assign(where, { isSupplier: true })
      if (filter.role === 'CUSTOMER') Object.assign(where, { isCustomer: true })
      if (filter.paymentTerm === 'CASH') Object.assign(where, { paymentTermDays: 0 })
      if (filter.paymentTerm === 'CREDIT') Object.assign(where, { paymentTermDays: { [Op.gt]: 0 } })
      if (filter.search) Object.assign(where, this.matches(filter.search))
      const profile = this.currentProfile(today, filter.taxFlag)
      // Una consulta agrupada sustituye al COUNT de findAndCountAll. Solo cruza perfiles al filtrar por RUT.
      const counts = await this.parties.count({
        where, group: ['status'], include: filter.taxFlag ? [{ ...profile, attributes: [] }] : undefined, transaction
      })
      const activeTotal = Number(counts.find(row => row.status === 'ACTIVE')?.count ?? 0)
      const archivedTotal = Number(counts.find(row => row.status === 'ARCHIVED')?.count ?? 0)
      const status = filter.status ?? 'ACTIVE'
      const total = status === 'ACTIVE' ? activeTotal : archivedTotal
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200)
      const offset = Math.max(filter.offset ?? 0, 0)

      if (offset >= total) return { items: [], total, activeTotal, archivedTotal }
      const sort = filter.sortBy === 'displayName' ? displayNameOrder() : filter.sortBy ?? 'name'
      const direction = filter.sortDirection ?? 'ASC'
      const rows = await this.parties.findAll({
        attributes: PARTY_ATTRIBUTES, where: { ...where, status }, include: [profile], order: [[sort, direction], ['id', direction]],
        limit, offset, raw: true, nest: true, transaction
      }) as unknown as PartyWithProfile[]

      return { items: rows.map(toParty), total, activeTotal, archivedTotal }
    })
  }

  async findById (id: string, today: string): Promise<ThirdParty | null> {
    return await this.unit.read(async (_tx, transaction) => await this.load(id, today, transaction))
  }

  async create (data: ThirdPartyData, profile: TaxProfileInput, actorId: string, today: string, id: string = randomUUID()): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const at = new Date()

      try {
        await this.parties.create({ ...data, id, idStore: this.storeId, status: 'ACTIVE', createdBy: actorId, updatedBy: actorId, createdAt: at, updatedAt: at }, { transaction })
      } catch (error) { duplicate(error) }
      await this.versions.create({ ...profile, id: randomUUID(), idStore: this.storeId, thirdPartyId: id, validTo: null, actorId, createdAt: at }, { transaction })

      return await this.load(id, today, transaction) as ThirdParty
    })
  }

  /** Bloquea al tercero: serializa edición, archivo y correcciones de perfil (en SQLite la escritura ya es en serie). */
  private async locked (id: string, transaction: Transaction): Promise<PartyRow> {
    const row = await this.parties.findOne({ attributes: ['id', 'isSupplier', 'status', 'updatedAt'], where: { id, idStore: this.storeId }, lock: transaction.LOCK.UPDATE, raw: true, transaction }) as unknown as PartyRow | null

    if (!row) throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe')

    return row
  }

  async update (id: string, data: ThirdPartyData, actorId: string, today: string, expectedUpdatedAt?: string | null): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const current = await this.locked(id, transaction)

      if (expectedUpdatedAt != null && iso(current.updatedAt) !== iso(expectedUpdatedAt)) {
        throw new ThirdPartyError('THIRD_PARTY_CHANGED', 'Otra persona cambió este proveedor después de que lo abriste. Vuelve a abrirlo y revisa los datos antes de guardar')
      }
      if (bool(current.isSupplier) && !data.isSupplier) {
        const pending = await supplierPending(this.storeId, this.schema, id, transaction)

        if (hasPending(pending)) throw new ThirdPartyError('THIRD_PARTY_SUPPLIER_IN_USE', `No se le puede quitar el rol de proveedor: ${describePending(pending, this.showAmounts)}`)
      }
      try {
        const [changed] = await this.parties.update({ ...data, updatedBy: actorId, updatedAt: new Date() }, { where: { id, idStore: this.storeId }, transaction })

        if (!changed) throw new ThirdPartyError('THIRD_PARTY_NOT_FOUND', 'El tercero no existe')
      } catch (error) { duplicate(error) }

      return await this.load(id, today, transaction) as ThirdParty
    })
  }

  async setStatus (id: string, status: ThirdPartyStatus, actorId: string, today: string, confirmPending = false): Promise<ThirdParty> {
    return await this.unit.transaction(async (_tx, transaction) => {
      const current = await this.locked(id, transaction)

      if (status === 'ARCHIVED' && current.status !== 'ARCHIVED' && !confirmPending) {
        const pending = await supplierPending(this.storeId, this.schema, id, transaction)

        if (hasPending(pending)) throw new ThirdPartyError('THIRD_PARTY_HAS_PENDING', `Todavía hay asuntos abiertos con este proveedor: ${describePending(pending, this.showAmounts)}`)
      }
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
      const current = await this.profilesOf(id, transaction)
      const last = current[current.length - 1]

      if (last && profile.validFrom <= last.validFrom) {
        throw new ThirdPartyError('THIRD_PARTY_PROFILE_NOT_AFTER', `La nueva vigencia debe empezar después del ${last.validFrom}`)
      }
      await this.versions.update({ validTo: profile.validFrom }, { where: { idStore: this.storeId, thirdPartyId: id, validTo: null }, transaction })
      await this.versions.create({ ...profile, id: randomUUID(), idStore: this.storeId, thirdPartyId: id, validTo: null, actorId, createdAt: new Date() }, { transaction })

      return await this.profilesOf(id, transaction)
    })
  }

  /**
   * Corrige la última versión del perfil (responsabilidades y fecha) cuando ninguna factura vigente la usó. Las
   * anteriores no se tocan: ya cerraron su vigencia. La primera versión también cubre las facturas anteriores a ella.
   */
  async correctProfile (id: string, versionId: string, profile: TaxProfileInput, actorId: string): Promise<TaxProfileVersion[]> {
    return await this.unit.transaction(async (_tx, transaction) => {
      await this.locked(id, transaction)
      const versions = await this.profilesOf(id, transaction)
      const last = versions[versions.length - 1]

      if (!last || last.id !== versionId) throw new ThirdPartyError('THIRD_PARTY_PROFILE_NOT_LAST', 'Solo se corrige la última vigencia registrada')
      const previous = versions[versions.length - 2]

      if (previous && profile.validFrom <= previous.validFrom) {
        throw new ThirdPartyError('THIRD_PARTY_PROFILE_NOT_AFTER', `La vigencia debe empezar después del ${previous.validFrom}`)
      }
      const from = profile.validFrom < last.validFrom ? profile.validFrom : last.validFrom
      const used = await SequelizeSupplierInvoiceModel.schema(this.schema).findOne({
        attributes: ['number'], where: { idStore: this.storeId, thirdPartyId: id, status: 'POSTED', ...(previous ? { issueDate: { [Op.gte]: from } } : {}) }, raw: true, transaction
      }) as unknown as PartyRow | null

      if (used) throw new ThirdPartyError('THIRD_PARTY_PROFILE_USED', `La factura #${String(used.number)} ya usó esta vigencia: programa una nueva en lugar de corregirla`)
      if (previous) await this.versions.update({ validTo: profile.validFrom }, { where: { id: previous.id }, transaction })
      await this.versions.update({ ...profile, reason: correctionReason(profile.reason, last), actorId }, { where: { id: last.id }, transaction })

      return await this.profilesOf(id, transaction)
    })
  }

  async profiles (id: string): Promise<TaxProfileVersion[]> {
    return await this.unit.read(async (_tx, transaction) => await this.profilesOf(id, transaction))
  }
}
