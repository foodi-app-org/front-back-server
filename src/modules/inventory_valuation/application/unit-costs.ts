import { fn, col, literal, Op } from 'sequelize'

import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import { SequelizeSaleCostLineModel } from '../infrastructure/db/sequelize/models/sequelize-cost-layer.model'

export interface UnitCostTotals { costMinor: bigint, unknownQty: number }

/**
 * Costo neto (ventas − reintegros) por unidad del catálogo en [from, to), desde el costo congelado (F11).
 * Clave `PRODUCT:<id>` | `EXTRA:<id>`. Sin tablas de valoración devuelve vacío.
 */
export async function loadUnitCosts (storeId: string, from: Date, to: Date): Promise<Map<string, UnitCostTotals>> {
  const schema = getTenantName(storeId)
  if (!await tableHasColumns(sequelizeStockHistoryProbe(connect(), schema), 'sale_cost_lines', ['saleRef'])) return new Map()
  const rows = await SequelizeSaleCostLineModel.schema(schema).findAll({
    attributes: [
      'unitType', 'unitId', 'sourceUnitId', 'kind',
      [fn('SUM', col('costMinor')), 'cost'],
      [fn('SUM', literal('CASE WHEN "costMinor" IS NULL THEN "qty" ELSE 0 END')), 'unknownQty']
    ],
    where: { idStore: storeId, createdAt: { [Op.gte]: from, [Op.lt]: to } },
    group: ['unitType', 'unitId', 'sourceUnitId', 'kind'],
    raw: true
  }) as unknown as Array<{ unitType: string, unitId: string, sourceUnitId: string | null, kind: string, cost: string | number | null, unknownQty: string | number | null }>
  const totals = new Map<string, UnitCostTotals>()
  for (const row of rows) {
    // Insumos de receta: el costo pertenece al plato vendido (F13).
    const key = row.sourceUnitId ? `PRODUCT:${row.sourceUnitId}` : `${row.unitType}:${row.unitId}`
    const current = totals.get(key) ?? { costMinor: 0n, unknownQty: 0 }
    const sign = row.kind === 'RETURN' ? -1n : 1n
    const cost = BigInt(Math.round(Number(row.cost ?? 0)))
    // Una devolución sin costo de una venta sin costo no deja pendiente: solo cuentan las ventas sin costo netas.
    const unknown = Number(row.unknownQty ?? 0) * (row.kind === 'RETURN' ? -1 : 1)
    totals.set(key, { costMinor: current.costMinor + sign * cost, unknownQty: current.unknownQty + unknown })
  }
  for (const total of totals.values()) total.unknownQty = Math.max(0, total.unknownQty)
  return totals
}
