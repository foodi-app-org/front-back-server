import { InventoryValuation, type UnitRef } from '@modules/inventory_valuation/application/inventory-valuation'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import type { Transaction } from 'sequelize'

import { isCosted } from '../domain/inventory-entry'
import { sequelizeStockHistoryProbe, tableHasColumns } from './stock-history-source'

export const COST_REQUIRED_CODE = 'INVENTORY_COST_REQUIRED'
export const COST_REQUIRED_MESSAGE = 'Este producto ya tiene un costo registrado y estas unidades entrarían sin costo. Indica de dónde salen: registra la compra, un conteo o una preparación.'

/**
 * ¿Una entrada sin costo borraría el costo conocido de la unidad? Se consulta con la unidad ya bloqueada
 * (`InventoryLedger.lock`), en la transacción que sube el stock: así ninguna vía de entrada antigua lo evita.
 */
export async function wouldLoseCost (transaction: Transaction, storeId: string, unit: UnitRef, stockBefore: number): Promise<boolean> {
  const probe = sequelizeStockHistoryProbe(connect(), getTenantName(storeId), transaction)

  if (!await tableHasColumns(probe, 'inventory_cost_layers', ['qtyOnHand'])) return false

  return isCosted(await new InventoryValuation(storeId, transaction).lock(unit, stockBefore))
}
