import { UniqueConstraintError } from 'sequelize'

import { PRODUCT_BARCODE_UNIQUE_INDEX } from '../db/sequelize/models/product-barcode-index'

/**
 * Postgres reports the index name; SQLite only lists the columns
 * ("UNIQUE constraint failed: …idStore, …ProBarCode").
 */
export const isDuplicateBarcodeError = (error: unknown): boolean => {
  if (!(error instanceof UniqueConstraintError)) return false
  const original = (error as any).original ?? (error as any).parent ?? {}
  const text = [
    original.constraint,
    original.message,
    error.message,
    ...Object.keys(error.fields ?? {})
  ].filter(Boolean).join(' ')

  return text.includes(PRODUCT_BARCODE_UNIQUE_INDEX) || text.includes('ProBarCode')
}
