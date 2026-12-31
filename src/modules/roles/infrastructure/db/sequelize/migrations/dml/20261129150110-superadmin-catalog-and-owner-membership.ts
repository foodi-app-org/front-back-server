import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { fullPermissions, normalizePermissionMap } from '../../../../../../../shared/infrastructure/authorization/permission-catalog'
import { removeTenantPrefix } from '../../../../../../../shared/utils/tenant.utils'
import { EMPLOYEE_TABLE, EmployeeStatus } from '../../../../../../employees/infrastructure/db/sequelize/models/sequelize-employee.model'
import { ROLE_MODEL } from '../../models/sequelize-roles.model'

/**
 * 1. Grants the SUPERADMIN role every permission of the RBAC catalog
 *    (new views/actions such as employees, approve, cancel, export).
 * 2. Guarantees the store owner has an ACTIVE SUPERADMIN membership.
 *
 * Lives in the roles module so it runs after the SUPERADMIN seed
 * (migrations are ordered by module folder, then by name).
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return

  const sequelize = queryInterface.sequelize
  const postgres = sequelize.getDialect() === 'postgres'
  const table = (name: string) => postgres ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const publicTable = (name: string) => postgres ? `"public"."${name}"` : `"public.${name}"`
  const idStore = removeTenantPrefix(schemaName)
  const now = new Date()
  // 1. SUPERADMIN gets the whole catalog
  const [superadmin] = await sequelize.query<{ idRole: string; permissions: unknown }>(
    `SELECT "idRole", "permissions" FROM ${table(ROLE_MODEL)} WHERE "name" = 'SUPERADMIN' LIMIT 1`,
    { type: QueryTypes.SELECT }
  )

  if (superadmin) {
    const merged = { ...normalizePermissionMap(superadmin.permissions), ...fullPermissions() }

    await queryInterface.bulkUpdate(
      { tableName: ROLE_MODEL, schema: schemaName },
      // A JS Date in bulkUpdate is stored as an integer by SQLite; let the DB stamp it.
      { permissions: JSON.stringify(merged), updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
      { idRole: superadmin.idRole }
    )
  }

  // 2. Owner membership
  let ownerId: string | null = null

  try {
    const [store] = await sequelize.query<{ id: string | null }>(
      `SELECT "id" FROM ${publicTable('stores')} WHERE "idStore" = :idStore LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { idStore } }
    )

    ownerId = store?.id ?? null
  } catch {
    ownerId = null
  }

  if (!ownerId || !superadmin) return

  const [membership] = await sequelize.query<{ eId: string }>(
    `SELECT "eId" FROM ${table(EMPLOYEE_TABLE)} WHERE "idUser" = :ownerId LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { ownerId } }
  )

  if (membership) {
    await queryInterface.bulkUpdate(
      { tableName: EMPLOYEE_TABLE, schema: schemaName },
      { idRole: superadmin.idRole, status: EmployeeStatus.ACTIVE, eState: 1, updatedAt: sequelize.literal('CURRENT_TIMESTAMP') },
      { eId: membership.eId }
    )

    return
  }

  // Legacy tables declare eEmail NOT NULL.
  let ownerEmail = `${ownerId}@owner.local`

  try {
    const [owner] = await sequelize.query<{ email: string | null }>(
      `SELECT "email" FROM ${publicTable('users')} WHERE "id" = :ownerId LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { ownerId } }
    )

    if (owner?.email) ownerEmail = owner.email
  } catch {
    // Keep the placeholder.
  }

  await queryInterface.bulkInsert({ tableName: EMPLOYEE_TABLE, schema: schemaName }, [{
    eId: uuidv4(),
    idStore,
    idUser: ownerId,
    eEmail: ownerEmail,
    idRole: superadmin.idRole,
    eState: 1,
    status: EmployeeStatus.ACTIVE,
    acceptedAt: now,
    createdAt: now,
    updatedAt: now
  }])
}

export const down = async (): Promise<void> => {
  // Permission grants and memberships are not rolled back automatically.
}
