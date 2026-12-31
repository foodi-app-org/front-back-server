import { QueryInterface } from 'sequelize'

import {
  PASSWORD_RESET_TABLE,
  passwordResetColumns,
  USER_IDENTITY_TABLE,
  USER_SECURITY_TABLE,
  userIdentityColumns,
  userSecurityColumns
} from '../../../models/sequelize-auth-security.models'

const exists = async (queryInterface: QueryInterface, tableName: string, schema: string): Promise<boolean> => {
  try {
    await queryInterface.describeTable({ tableName, schema })

    return true
  } catch {
    return false
  }
}

/**
 * Global identity security tables (public schema):
 * user_security, user_identities (unique provider+subject) and
 * password_reset_tokens (unique token hash).
 */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  if (!(await exists(queryInterface, USER_SECURITY_TABLE, schemaName))) {
    await queryInterface.createTable({ tableName: USER_SECURITY_TABLE, schema: schemaName }, userSecurityColumns)
  }

  if (!(await exists(queryInterface, USER_IDENTITY_TABLE, schemaName))) {
    const table = { tableName: USER_IDENTITY_TABLE, schema: schemaName }

    await queryInterface.createTable(table, userIdentityColumns)
    await queryInterface.addIndex(table, ['provider', 'subject'], { unique: true, name: 'user_identities_provider_subject_unique' })
    await queryInterface.addIndex(table, ['userId'], { name: 'user_identities_user_idx' })
  }

  if (!(await exists(queryInterface, PASSWORD_RESET_TABLE, schemaName))) {
    const table = { tableName: PASSWORD_RESET_TABLE, schema: schemaName }

    await queryInterface.createTable(table, passwordResetColumns)
    await queryInterface.addIndex(table, ['userId'], { name: 'password_reset_tokens_user_idx' })
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  await queryInterface.dropTable({ tableName: PASSWORD_RESET_TABLE, schema: schemaName })
  await queryInterface.dropTable({ tableName: USER_IDENTITY_TABLE, schema: schemaName })
  await queryInterface.dropTable({ tableName: USER_SECURITY_TABLE, schema: schemaName })
}
