import type { QueryInterface } from 'sequelize'

import { createInventoryValuationTables, dropInventoryValuationTables } from '@modules/inventory_valuation/infrastructure/db/sequelize/inventory-valuation-schema'
import { createPurchaseOrderTables, dropPurchaseOrderTables } from '@modules/purchases/infrastructure/db/sequelize/purchases-schema'
import { createThirdPartiesTables, dropThirdPartiesTables } from '@modules/third_parties/infrastructure/db/sequelize/third-parties-schema'

/**
 * Módulo de proveedores (roadmap 07 F1–F13): terceros, compras, valoración, costo de ventas y recetas.
 * Idempotente por grupo: si la tabla centinela del grupo ya existe, el grupo se omite.
 */
async function exists (qi: QueryInterface, schema: string, tableName: string): Promise<boolean> {
  try {
    await qi.describeTable({ schema, tableName })
    return true
  } catch { return false }
}

export async function up (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  if (!await exists(qi, schema, 'third_parties')) await createThirdPartiesTables(qi, schema)
  if (!await exists(qi, schema, 'purchase_orders')) await createPurchaseOrderTables(qi, schema)
  if (!await exists(qi, schema, 'inventory_cost_layers')) await createInventoryValuationTables(qi, schema)
}

export async function down (qi: QueryInterface, schema: string): Promise<void> {
  if (schema === 'public') return
  await dropInventoryValuationTables(qi, schema)
  await dropPurchaseOrderTables(qi, schema)
  await dropThirdPartiesTables(qi, schema)
}
