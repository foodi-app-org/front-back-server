import { sequelizeSqlPort } from '@shared/infrastructure/persistence/partitioning'

import { isTaxDecisionPending, TaxProfile } from '../domain/tax-profile'

/** SQL plano: el historial particionado de ventas no tiene modelo Sequelize. */
export const readHasSales = async (storeId: string): Promise<boolean> => {
  const sql = sequelizeSqlPort(storeId)
  const sales = await sql.query<{ saleId: string }>(`SELECT "saleId" FROM ${sql.table('sale_index')} LIMIT 1`)

  return sales.length > 0
}

/** Añade lo que `blocksSaleByTaxDecision` necesita; solo consulta las ventas si falta definir los impuestos. */
export const withSalesHistory = async (storeId: string, profile: TaxProfile): Promise<TaxProfile> =>
  isTaxDecisionPending(profile) ? { ...profile, hasSales: await readHasSales(storeId) } : profile
