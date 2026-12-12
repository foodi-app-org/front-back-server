import { Op } from 'sequelize'

import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import { SequelizeSecurityEventModel } from '../../auth/infrastructure/db/sequelize/models/sequelize-session-audit.models'

/** Audit types shown in the store's employee activity. */
export const EMPLOYEE_ACTIVITY_TYPES = [
  'EMPLOYEE_INVITED',
  'EMPLOYEE_INVITATION_RESENT',
  'EMPLOYEE_INVITATION_REVOKED',
  'EMPLOYEE_INVITATION_ACCEPTED',
  'EMPLOYEE_ROLE_CHANGED',
  'EMPLOYEE_SUSPENDED',
  'EMPLOYEE_REACTIVATED',
  'EMPLOYEE_REMOVED',
  'STORE_OWNERSHIP_TRANSFERRED'
] as const

/** Only the most recent events are scanned (enough for an on-screen history). */
const SCAN_LIMIT = 1000

export interface EmployeeActivityItem {
  id: string
  type: string
  at: Date
  actorName: string | null
  actorEmail: string | null
  eId: string | null
  employeeName: string | null
  employeeEmail: string | null
  details: Record<string, unknown>
}

/**
 * Employee activity of ONE store (always the caller's active store: the
 * resolver never accepts another id). Filter by subject or verified actor.
 * Newest first, paginated.
 */
export const listEmployeeActivity = async (
  idStore: string,
  options: { eId?: string | null, actorId?: string, page?: number | null, max?: number | null } = {}
): Promise<{ data: EmployeeActivityItem[], total: number }> => {
  const max = Math.min(100, Math.max(1, Math.floor(Number(options.max ?? 20)) || 20))
  const page = Math.max(1, Math.floor(Number(options.page ?? 1)) || 1)

  const rows = await SequelizeSecurityEventModel.schema('public').findAll({
    where: {
      idStore,
      type: { [Op.in]: [...EMPLOYEE_ACTIVITY_TYPES] },
      ...(options.actorId ? { actorId: options.actorId } : {})
    },
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: SCAN_LIMIT,
    raw: true
  }) as Array<{ id: string, type: string, userId: string | null, actorId: string | null, metadata: unknown, createdAt: Date }>

  const parsed = rows.map(row => ({
    ...row,
    metadata: (typeof row.metadata === 'string' ? safeJson(row.metadata) : row.metadata ?? {}) as Record<string, unknown>
  }))

  const filtered = options.eId
    ? parsed.filter(row => row.metadata.eId === options.eId)
    : parsed

  const pageRows = filtered.slice((page - 1) * max, page * max)

  const actorIds = [...new Set(pageRows.map(row => row.actorId).filter((id): id is string => Boolean(id)))]
  const actors = actorIds.length
    ? await models.User.schema('public').findAll({ attributes: ['id', 'name', 'email'], where: { id: actorIds }, raw: true }) as Array<{ id: string, name: string | null, email: string }>
    : []
  const actorById = new Map(actors.map(actor => [actor.id, actor]))

  return {
    total: filtered.length,
    data: pageRows.map(row => {
      const { eId, employeeName, employeeEmail, ...details } = row.metadata
      const actor = row.actorId ? actorById.get(row.actorId) : undefined
      return {
        id: row.id,
        type: row.type,
        at: new Date(row.createdAt),
        actorName: actor?.name ?? null,
        actorEmail: actor?.email ?? null,
        eId: typeof eId === 'string' ? eId : null,
        employeeName: typeof employeeName === 'string' ? employeeName : null,
        employeeEmail: typeof employeeEmail === 'string' ? employeeEmail : null,
        details
      }
    })
  }
}

const safeJson = (value: string): unknown => {
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}
