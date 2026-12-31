import { Op } from 'sequelize'

import type {
  TemporarySessionRecord,
  TemporarySessionRepository
} from '../../domain/repositories/temporary-session.repository'
import { SequelizeTemporarySessionModel } from '../db/sequelize/models/sequelize-session-audit.models'

const toRecord = (row: Record<string, unknown> | null): TemporarySessionRecord | null => row
  ? {
      id: String(row.id),
      userId: String(row.userId),
      employeeId: (row.employeeId as string | null) ?? null,
      idStore: String(row.idStore),
      purpose: row.purpose as TemporarySessionRecord['purpose'],
      method: row.method as TemporarySessionRecord['method'],
      sourceId: (row.sourceId as string | null) ?? null,
      createdAt: new Date(row.createdAt as string),
      expiresAt: new Date(row.expiresAt as string),
      revokedAt: row.revokedAt ? new Date(row.revokedAt as string) : null
    }
  : null

export class SequelizeTemporarySessionRepository implements TemporarySessionRepository {
  private model () {
    return SequelizeTemporarySessionModel.schema('public')
  }

  async create (input: Omit<TemporarySessionRecord, 'id' | 'createdAt' | 'revokedAt'>): Promise<TemporarySessionRecord> {
    const row = await this.model().create(input as never)

    return toRecord(row.get({ plain: true }))!
  }

  async findById (id: string): Promise<TemporarySessionRecord | null> {
    return toRecord(await this.model().findOne({ where: { id }, raw: true }) as Record<string, unknown> | null)
  }

  async revoke (filter: { id?: string, sourceId?: string, userId?: string, idStore?: string }, reason: string): Promise<string[]> {
    const where: Record<string, unknown> = { revokedAt: null, expiresAt: { [Op.gt]: new Date() } }

    for (const [key, value] of Object.entries(filter)) if (value) where[key] = value
    if (Object.keys(where).length <= 2) return []

    const rows = await this.model().findAll({ attributes: ['id'], where, raw: true }) as Array<{ id: string }>

    if (rows.length === 0) return []
    const ids = rows.map(row => row.id)

    await this.model().update({ revokedAt: new Date(), revokedReason: reason }, { where: { id: ids, revokedAt: null } })

    return ids
  }
}
