import { Op } from 'sequelize'
import { SequelizeEmployeeModel } from '@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import type { GraphQLContext } from '@shared/types/context'
import { getTenantName } from '@shared/utils/tenant.utils'
import { SalePaymentActorRole } from 'generated/graphql'

import { UserServices } from '../../../../user/main/factories/user-services.factory'
import type { SalePayment } from '../../../domain/entities/sale-payment.entity'

const storeOwners = new WeakMap<GraphQLContext, Map<string, Promise<string | null>>>()

type EmployeeProfile = Pick<SequelizeEmployeeModel, 'eId' | 'name'>

const employeeProfiles = new WeakMap<GraphQLContext, Map<string, Promise<EmployeeProfile | null>>>()

function memoize<T> (
  cache: WeakMap<GraphQLContext, Map<string, Promise<T | null>>>,
  context: GraphQLContext,
  key: string,
  read: () => Promise<T | null>
): Promise<T | null> {
  let entries = cache.get(context)

  if (!entries) {
    entries = new Map()
    cache.set(context, entries)
  }
  let result = entries.get(key)

  if (!result) {
    result = read().catch(() => null)
    entries.set(key, result)
  }

  return result
}

function storeOwnerId (idStore: string, context: GraphQLContext): Promise<string | null> {
  return memoize(storeOwners, context, idStore, async () => {
    const store = await models.Store.schema('public').findOne({
      attributes: ['id'], where: { idStore }, raw: true
    }) as { id?: string | null } | null

    return store?.id ?? null
  })
}

export interface AttendantIdentity {
  name: string | null
  role: SalePaymentActorRole
  /** Only the active employee profile that the profile endpoint can open. */
  profile: EmployeeProfile | null
}

const attendantIdentities = new WeakMap<GraphQLContext, Map<string, Promise<AttendantIdentity | null>>>()

/**
 * Identity of whoever attended a table. Unlike the profile lookup it also resolves the store
 * owner (not an employee) and employees already deactivated, so history keeps its name.
 */
export function findAttendantIdentity (idStore: string, actorId: string, context: GraphQLContext): Promise<AttendantIdentity | null> {
  return memoize(attendantIdentities, context, JSON.stringify([idStore, actorId]), async () => {
    const profile = await findEmployeeProfile(idStore, actorId, context)

    if (profile) return { name: profile.name, role: SalePaymentActorRole.Employee, profile }
    if (await storeOwnerId(idStore, context) === actorId) {
      return { name: (await UserServices.findById.execute(actorId))?.name ?? null, role: SalePaymentActorRole.Superadmin, profile: null }
    }
    const rows = await SequelizeEmployeeModel.schema(getTenantName(idStore)).findAll({
      attributes: ['eId', 'name'], where: { idStore, idUser: actorId }, limit: 2
    })

    return rows.length === 1 ? { name: rows[0].name, role: SalePaymentActorRole.Employee, profile: null } : null
  })
}

function attributable (payment: SalePayment, context: GraphQLContext): boolean {
  return payment.idStore === context.restaurant && Boolean(payment.actorId) &&
    payment.direction === 'COLLECTION' && payment.status === 'CONFIRMED'
}

export interface ActorStanding {
  isOwner: boolean
  employment: 'ACTIVE' | 'SUSPENDED' | 'REVOKED' | 'INVITED' | null
  /** Profile id, only while the employee still has an openable profile (eState > 0). */
  employeeId: string | null
}

const actorStandings = new WeakMap<GraphQLContext, Map<string, Promise<ActorStanding | null>>>()

/**
 * Current relationship of a user with the store: owner and/or employee (any state).
 * Unlike findAttendantIdentity it never collapses an owner who is also an employee.
 */
export function findActorStanding (idStore: string, actorId: string, context: GraphQLContext): Promise<ActorStanding | null> {
  return memoize(actorStandings, context, JSON.stringify([idStore, actorId]), async () => {
    const isOwner = await storeOwnerId(idStore, context) === actorId
    const rows = await SequelizeEmployeeModel.schema(getTenantName(idStore)).findAll({
      attributes: ['eId', 'status', 'eState'], where: { idStore, idUser: actorId }, limit: 2
    })
    // Two rows would be ambiguous: report ownership only, never guess an employee.
    const row = rows.length === 1 ? rows[0] : null
    const known = ['ACTIVE', 'SUSPENDED', 'REVOKED', 'INVITED']
    const employment = row == null ? null
      : Number(row.eState) <= 0 ? 'REVOKED'
        : known.includes(row.status) ? row.status as ActorStanding['employment'] : null

    return { isOwner, employment, employeeId: row != null && Number(row.eState) > 0 ? row.eId : null }
  })
}

export function findEmployeeProfile (idStore: string, actorId: string, context: GraphQLContext): Promise<EmployeeProfile | null> {
  return memoize(employeeProfiles, context, JSON.stringify([idStore, actorId]), async () => {
    // Suspended employees still have a profile. Use the same visibility rule as the profile endpoint.
    const rows = await SequelizeEmployeeModel.schema(getTenantName(idStore)).findAll({
      attributes: ['eId', 'name'],
      where: { idStore, idUser: actorId, eState: { [Op.gt]: 0 } },
      limit: 2
    })

    return rows.length === 1 ? rows[0] : null
  })
}

async function readableEmployee (payment: SalePayment, context: GraphQLContext): Promise<EmployeeProfile | null> {
  if (!attributable(payment, context)) return null
  try {
    const access = requirePermission(context, 'employees', 'read')

    return access.idStore === payment.idStore ? await findEmployeeProfile(payment.idStore, payment.actorId, context) : null
  } catch {
    return null
  }
}

export const paymentActorResolvers = {
  async actorRole (payment: SalePayment, _args: unknown, context: GraphQLContext) {
    if (!attributable(payment, context)) return null
    const ownerId = await storeOwnerId(payment.idStore, context)

    if (ownerId === payment.actorId) return SalePaymentActorRole.Superadmin

    return await findEmployeeProfile(payment.idStore, payment.actorId, context) ? SalePaymentActorRole.Employee : null
  },
  async actorEmployeeId (payment: SalePayment, _args: unknown, context: GraphQLContext) {
    return (await readableEmployee(payment, context))?.eId ?? null
  },
  async actorEmployeeName (payment: SalePayment, _args: unknown, context: GraphQLContext) {
    return (await readableEmployee(payment, context))?.name ?? null
  }
}
