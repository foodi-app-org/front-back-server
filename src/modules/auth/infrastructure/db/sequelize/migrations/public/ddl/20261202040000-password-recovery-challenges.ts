import { QueryInterface } from 'sequelize'

import {
  PASSWORD_RECOVERY_CHALLENGE_TABLE,
  passwordRecoveryChallengeColumns
} from '../../../models/sequelize-password-recovery.model'

/** WhatsApp password-recovery codes (hash only), used while there is no e-mail provider. */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  const table = { tableName: PASSWORD_RECOVERY_CHALLENGE_TABLE, schema: schemaName }

  try {
    await queryInterface.describeTable(table)

    return
  } catch {
    // Table does not exist yet.
  }

  await queryInterface.createTable(table, passwordRecoveryChallengeColumns)
  await queryInterface.addIndex(table, ['userId'], { name: 'password_recovery_challenges_user_idx' })
  await queryInterface.addIndex(table, ['expiresAt'], { name: 'password_recovery_challenges_expires_idx' })
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: PASSWORD_RECOVERY_CHALLENGE_TABLE, schema: schemaName })
}
