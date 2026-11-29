import type { PubSub } from 'graphql-subscriptions'

import {
  type AccessEventKind,
  type AccessEventReason,
  pubsubAccessEvents
} from '../../../../shared/infrastructure/realtime/access-events'
import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { EmployeeStatus, SequelizeEmployeeModel } from '../db/sequelize/models/sequelize-employee.model'

/**
 * Notifies the ACTIVE employees of the given roles (role deactivated or its
 * permissions edited). Best effort: never fails the role operation.
 */
export const notifyRoleMembers = async (
  pubsub: PubSub | null | undefined,
  idStore: string | null | undefined,
  roleIds: string[],
  kind: AccessEventKind,
  reason: AccessEventReason
): Promise<void> => {
  if (!pubsub || !idStore || roleIds.length === 0) return

  try {
    const members = await SequelizeEmployeeModel.schema(getTenantName(idStore)).findAll({
      attributes: ['idUser'],
      where: { idStore, idRole: roleIds, status: EmployeeStatus.ACTIVE },
      raw: true
    }) as Array<{ idUser: string | null }>

    const events = pubsubAccessEvents(pubsub)

    for (const { idUser } of members) {
      if (idUser) await events.publish({ userId: idUser, idStore, kind, reason })
    }
  } catch (error) {
    console.error('[AccessEvents] role members not notified:', error instanceof Error ? error.message : error)
  }
}
