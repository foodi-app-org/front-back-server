import { Op, QueryInterface } from 'sequelize'

import { DeviceColumns, USER_DEVICE_MODEL } from '../../models/sequelize-model'

/**
 * Migration: Creates the `devices` table in the given schema.
 *
 * @param {QueryInterface} queryInterface - Sequelize query interface used to execute SQL operations.
 * @param {string} schemaName - The schema where the table will be created.
 * @returns {Promise<void>} A promise that resolves when the table has been created.
 */
export const up = async (
  queryInterface: QueryInterface,
  schemaName: string
): Promise<void> => {
  await queryInterface.createTable(
    {
      tableName: USER_DEVICE_MODEL,
      schema: schemaName
    },
    DeviceColumns
  )
  // Sign-in looks a device up by fingerprint and user; the list reads the most recent ones.
  await queryInterface.addIndex({ tableName: USER_DEVICE_MODEL, schema: schemaName }, ['deviceId', 'userId'], { name: `${schemaName}_user_devices_device_user` })
  await queryInterface.addIndex({ tableName: USER_DEVICE_MODEL, schema: schemaName }, ['updatedAt'], { name: `${schemaName}_user_devices_updated` })
  // Uniqueness per (deviceId, userId). NULL userId is not unique in SQL, so anonymous rows get their own partial index.
  await queryInterface.addIndex({ tableName: USER_DEVICE_MODEL, schema: schemaName }, ['deviceId', 'userId'], {
    name: `${schemaName}_user_devices_device_user_uq`,
    unique: true,
    where: { userId: { [Op.ne]: null } }
  })
  await queryInterface.addIndex({ tableName: USER_DEVICE_MODEL, schema: schemaName }, ['deviceId'], {
    name: `${schemaName}_user_devices_device_anon_uq`,
    unique: true,
    where: { userId: null }
  })
}

/**
 * Migration: Drops the `devices` table from the given schema.
 *
 * @param {string} schemaName - The schema from which the table will be dropped.
 * @param {QueryInterface} queryInterface - Sequelize query interface used to execute SQL operations.
 * @returns {Promise<void>} A promise that resolves when the table has been dropped.
 */
export const down = async (
  schemaName: string,
  queryInterface: QueryInterface
): Promise<void> => {
  await queryInterface.dropTable({
    tableName: USER_DEVICE_MODEL,
    schema: schemaName
  })
}
