import { models } from '@shared/infrastructure/db/sequelize/orm/models'

import type {
 LicenseRepository, LicenseRow, LicenseRowPatch
} from '../../../application/license.service'
import { LICENSE_STATE_ATTRIBUTES } from './license-state.model'

const toRow = (raw: Record<string, unknown>): LicenseRow => ({
  idStore: String(raw.idStore),
  installationId: (raw.installationId as string | null) ?? null,
  billingStoreId: (raw.billingStoreId as string | null) ?? null,
  ownerEmail: (raw.ownerEmail as string | null) ?? null,
  permit: (raw.permit as string | null) ?? null,
  permitSeq: raw.permitSeq === null || raw.permitSeq === undefined ? null : Number(raw.permitSeq),
  permitIat: raw.permitIat === null || raw.permitIat === undefined ? null : Number(raw.permitIat),
  // BIGINT comes back as a string on PostgreSQL.
  maxTrustedTimeMs: Number(raw.maxTrustedTimeMs ?? 0) || 0,
  lastRefreshAt: raw.lastRefreshAt ? new Date(raw.lastRefreshAt as string) : null,
  lastError: (raw.lastError as string | null) ?? null
})

export class SequelizeLicenseRepository implements LicenseRepository {
  async find (idStore: string): Promise<LicenseRow | null> {
    const raw = await models.LicenseState.schema('public').findOne({
      attributes: LICENSE_STATE_ATTRIBUTES, where: { idStore }, raw: true
    }) as Record<string, unknown> | null

    return raw ? toRow(raw) : null
  }

  async save (idStore: string, patch: LicenseRowPatch): Promise<LicenseRow> {
    const Model = models.LicenseState.schema('public')
    const [count] = await Model.update({ ...patch, updatedAt: new Date() }, { where: { idStore } })

    if (count === 0) await Model.create({ idStore, maxTrustedTimeMs: 0, ...patch })
    const row = await this.find(idStore)

    if (!row) throw new Error('license_states: fila no encontrada tras guardar')

    return row
  }
}
