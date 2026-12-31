import { QueryInterface } from 'sequelize'

import { PENDING_INVITATION_TABLE, pendingInvitationColumns } from '../../../models/sequelize-pending-invitation.model'

/**
 * Public index of pending invitations by email ("stores that invited me").
 * Lives in the schema received by the runner ("public").
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: PENDING_INVITATION_TABLE, schema: schemaName }

  try {
    await queryInterface.describeTable(table)

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable(table, pendingInvitationColumns)
  await queryInterface.addIndex(table, ['idStore', 'eId'], {
    unique: true,
    name: 'pending_invitations_store_employee_unique'
  })
  await queryInterface.addIndex(table, ['email'], { name: 'pending_invitations_email' })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: PENDING_INVITATION_TABLE, schema: schemaName })
}
