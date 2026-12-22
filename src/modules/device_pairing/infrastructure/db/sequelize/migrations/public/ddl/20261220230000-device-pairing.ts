import { QueryInterface } from 'sequelize'

import {
  DEVICE_PAIRING_CODE_TABLE,
  DEVICE_PAIRING_SETTINGS_TABLE,
  devicePairingCodeColumns,
  devicePairingSettingsColumns,
  PAIRED_DEVICE_SESSION_TABLE,
  PAIRED_DEVICE_TABLE,
  pairedDeviceColumns,
  pairedDeviceSessionColumns
} from '../../../device-pairing.models'

const TABLES = [
  { name: DEVICE_PAIRING_CODE_TABLE, columns: devicePairingCodeColumns },
  { name: PAIRED_DEVICE_TABLE, columns: pairedDeviceColumns },
  { name: PAIRED_DEVICE_SESSION_TABLE, columns: pairedDeviceSessionColumns },
  { name: DEVICE_PAIRING_SETTINGS_TABLE, columns: devicePairingSettingsColumns }
]
const INDEXES: Array<{ table: string, name: string, fields: string[] }> = [
  // Device lookup on every sign-in / store operation from the network.
  { table: PAIRED_DEVICE_TABLE, name: 'paired_devices_store_secret', fields: ['idStore', 'secretHash'] },
  { table: PAIRED_DEVICE_TABLE, name: 'paired_devices_secret', fields: ['secretHash'] },
  { table: PAIRED_DEVICE_TABLE, name: 'paired_devices_store_created', fields: ['idStore', 'createdAt'] },
  { table: PAIRED_DEVICE_SESSION_TABLE, name: 'paired_device_sessions_device', fields: ['pairedDeviceId'] }
]

/** Device pairing (codes, devices, their sessions, per-store requirement). Idempotent. */
export const up = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  for (const table of TABLES) {
    const ref = { tableName: table.name, schema: schemaName }
    let exists = true

    try {
      await queryInterface.describeTable(ref)
    } catch {
      exists = false
    }
    if (!exists) await queryInterface.createTable(ref, table.columns)
  }
  for (const index of INDEXES) {
    const ref = { tableName: index.table, schema: schemaName }
    const existing = await queryInterface.showIndex(ref) as Array<{ name: string }>

    if (!existing.some(item => item.name === index.name)) {
      await queryInterface.addIndex(ref, index.fields, { name: index.name })
    }
  }
}

export const down = async (queryInterface: QueryInterface, schemaName = 'public'): Promise<void> => {
  for (const table of [...TABLES].reverse()) {
    await queryInterface.dropTable({ tableName: table.name, schema: schemaName }).catch(() => undefined)
  }
}
