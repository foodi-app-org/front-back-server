import { Op } from 'sequelize'

import { GeolocationServices } from '@modules/geolocations/infrastructure/services'
import { ThirdPartiesService } from '@modules/third_parties/application/third-parties.usecases'
import { bogotaDate, profileAt, type TaxProfileFlags } from '@modules/third_parties/domain/third-party'
import { SequelizeThirdPartyModel, SequelizeThirdPartyTaxProfileModel } from '@modules/third_parties/infrastructure/db/sequelize/models/sequelize-third-party.model'
import { SequelizeThirdPartyRepository } from '@modules/third_parties/infrastructure/repositories/sequelize-third-party.repository'
import { MigrationFolder } from '@shared/infrastructure/db/sequelize/migrations/umzug.config'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import { getTenantName } from '@shared/utils/tenant.utils'

import type { SupplierWriter } from '../../application/supplier-import.processor'
import type { ImportRowRecord, SupplierDirectory } from '../../application/supplier-import.service'
import {
 changesOf, type IndexedPlace, indexPlaces, mergeSupplier
} from '../../domain/evaluate-row'
import {
 type CatalogParty, FLAG_FIELDS, importFail
} from '../../domain/supplier-import'

type Row = Record<string, unknown>
const bool = (value: unknown): boolean => value === true || value === 1 || value === '1'
const PARTY_ATTRIBUTES = ['id', 'kind', 'docType', 'docNumber', 'name', 'tradeName', 'email', 'phone', 'address', 'municipalityCode', 'contactName', 'paymentTermDays', 'isSupplier', 'isCustomer', 'notes', 'status', 'updatedAt']

/** Lecturas del directorio de terceros y del catálogo de municipios para la importación. */
export class SequelizeSupplierDirectory implements SupplierDirectory {
  private readonly tenant: string

  constructor (private readonly storeId: string) { this.tenant = getTenantName(storeId) }

  async byDocNumbers (docNumbers: readonly string[]): Promise<CatalogParty[]> {
    if (docNumbers.length === 0) return []
    const parties = await SequelizeThirdPartyModel.schema(this.tenant).findAll({
      attributes: PARTY_ATTRIBUTES, where: { idStore: this.storeId, docNumber: { [Op.in]: [...docNumbers] } }, order: [['id', 'ASC']], raw: true
    }) as unknown as Row[]

    if (parties.length === 0) return []
    const profiles = await SequelizeThirdPartyTaxProfileModel.schema(this.tenant).findAll({
      attributes: ['thirdPartyId', 'validFrom', 'validTo', ...FLAG_FIELDS], where: { idStore: this.storeId, thirdPartyId: { [Op.in]: parties.map(({ id }) => String(id)) } }, raw: true
    }) as unknown as Array<Row & { validFrom: string, validTo: string | null }>
    const byParty = new Map<string, typeof profiles>()

    for (const profile of profiles) byParty.set(String(profile.thirdPartyId), [...(byParty.get(String(profile.thirdPartyId)) ?? []), profile])
    const today = bogotaDate()

    return parties.map(party => {
      const profile = profileAt(byParty.get(String(party.id)) ?? [], today)

      return {
        ...party, paymentTermDays: Number(party.paymentTermDays ?? 0), isSupplier: bool(party.isSupplier), isCustomer: bool(party.isCustomer), updatedAt: new Date(party.updatedAt as string).toISOString(),
        flags: profile === null ? null : Object.fromEntries(FLAG_FIELDS.map(field => [field, bool(profile[field])])) as unknown as TaxProfileFlags
      } as unknown as CatalogParty
    })
  }

  private static places: Promise<readonly IndexedPlace[]> | null = null

  /** Catálogo estático de municipios: una carga por proceso; si falla no se guarda. */
  async places (): Promise<readonly IndexedPlace[]> {
    SequelizeSupplierDirectory.places ??= GeolocationServices.searchMunicipalities.all().then(indexPlaces).catch((error: unknown) => {
      SequelizeSupplierDirectory.places = null
      throw error
    })

    return await SequelizeSupplierDirectory.places
  }

  async userName (userId: string): Promise<string | null> {
    const user = await models.User.schema(MigrationFolder.Public).findOne({ attributes: ['name'], where: { id: userId }, raw: true }) as unknown as { name?: string | null } | null

    return user?.name?.trim() || null
  }
}

/** Escribe con los casos de uso del formulario de proveedores: las mismas reglas, un proveedor por transacción. */
export class ThirdPartySupplierWriter implements SupplierWriter {
  private readonly parties: ThirdPartiesService

  constructor (storeId: string) { this.parties = new ThirdPartiesService(new SequelizeThirdPartyRepository(storeId)) }

  async create (id: string, { evaluation }: ImportRowRecord, actorId: string): Promise<void> {
    // La fila ya creó su proveedor antes de una caída: no se repite.
    if (await this.parties.get(id)) return
    const { kind, docType, docNumber, name, ...rest } = evaluation.values

    if (!kind || !docType || !docNumber || !name) return importFail('SUPPLIER_IMPORT_ROW_INVALID', 'Faltan datos obligatorios del proveedor.')
    await this.parties.create({ ...rest, kind, docType, docNumber, name, isSupplier: true, isCustomer: false }, evaluation.flags, actorId, id)
  }

  async update (id: string, { evaluation }: ImportRowRecord, actorId: string): Promise<void> {
    const party = await this.parties.get(id) ?? importFail('SUPPLIER_IMPORT_ROW_INVALID', 'El proveedor ya no existe.')
    const current: CatalogParty = { ...party, flags: null }

    if (party.status === 'ARCHIVED' && evaluation.kind !== 'ARCHIVED') importFail('SUPPLIER_IMPORT_ARCHIVED', 'Alguien archivó este proveedor después de confirmar. Restáuralo si lo necesitas.')

    // Lo guardado se lee justo antes de escribir: solo cambian las celdas con dato, y una edición simultánea no se pisa.
    if (!party.isSupplier || changesOf(current, evaluation.values).length > 0) await this.parties.update(id, mergeSupplier(current, evaluation.values), actorId, party.updatedAt)
    if (party.status === 'ARCHIVED') await this.parties.restore(id, actorId)
  }
}
