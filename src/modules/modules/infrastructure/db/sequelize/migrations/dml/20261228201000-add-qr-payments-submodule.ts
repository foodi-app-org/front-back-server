import { QueryInterface, QueryTypes } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Adds "Cobros con QR" (/finance/qr-payments): the merchant's account, charges still open and incidents to resolve.
 * Idempotent: it never duplicates the entry.
 */
const QR_PAYMENTS = { smName: 'Cobros con QR', view: 'finance', smPath: 'finance/qr-payments', smPriority: 7, smIcon: 'IconQrCode' }

export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  if (schemaName === 'public') return
  const sequelize = queryInterface.sequelize
  const table = (name: string) => sequelize.getDialect() === 'postgres' ? `"${schemaName}"."${name}"` : `"${schemaName}.${name}"`
  const [parent] = await sequelize.query<{ mId: string }>(
    `SELECT "mId" FROM ${table(MODULES_MODEL)} WHERE "mPath" = 'finance' LIMIT 1`, { type: QueryTypes.SELECT })

  if (!parent) return
  const [existing] = await sequelize.query<{ smId: string }>(
    `SELECT "smId" FROM ${table(SUB_MODULES_MODEL)} WHERE "smPath" = :path LIMIT 1`,
    { type: QueryTypes.SELECT, replacements: { path: QR_PAYMENTS.smPath } })

  if (existing) return
  const now = new Date()

  await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, [{
    ...QR_PAYMENTS, smId: uuidv4(), smState: 1, mId: parent.mId, createdAt: now, updatedAt: now
  }])
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, { smPath: QR_PAYMENTS.smPath }, {})
}
