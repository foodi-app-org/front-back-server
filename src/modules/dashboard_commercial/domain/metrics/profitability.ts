import { percentOf } from './metric-registry'
import {
 classifyOutcome, grossOutcome, type ProfitVerdict
} from './profitability-engine'

/**
 * Rentabilidad bruta por producto o categoría, desde acumulados exactos en centavos. Puro: los datos
 * los entrega la infraestructura (rollup de ventas, devoluciones, costo congelado).
 */
export interface DimensionFacts {
  key: string
  /** Neto de mercancía de las ventas del periodo asignado a la dimensión (null = sin ventas). */
  saleNetMinor: bigint
  saleUnits: number
  /** Devoluciones confirmadas en el periodo: unidades e importe sin impuesto (monto − impuesto del ítem). */
  refundUnits: number
  refundExTaxMinor: bigint
  saleCostMinor: bigint
  saleUnknownQty: number
  returnCostMinor: bigint
  returnUnknownQty: number
  /** Parte de `saleCostMinor` y `saleUnknownQty` que es de los complementos del producto. */
  extraSaleCostMinor: bigint
  extraSaleUnknownQty: number
}

export interface ProfitRowCalc {
  key: string
  units: number
  revenueExTax: bigint | null
  cost: bigint | null
  profit: bigint | null
  marginPct: number | null
  markupPct: number | null
  profitSharePct: number | null
  unknownCostUnits: number
  /** Unidades vendidas brutas y su costo congelado sin complementos (null si alguna venta no tiene costo): base del costo unitario histórico. */
  saleUnits: number
  saleCost: bigint | null
  belowCost: boolean
  /** Veredicto del motor único (`profitability-engine`), el mismo del diagnóstico del producto. */
  verdict: ProfitVerdict
}

export type Order = 'PROFIT_DESC' | 'PROFIT_ASC' | 'MARGIN_ASC' | 'MARGIN_DESC'

/**
 * `salesTaxMinor`: impuesto recaudado en las ventas del periodo. El rollup por producto guarda el neto
 * repartido por línea sin su impuesto: solo si el periodo no tiene impuestos el ingreso sin impuestos de
 * una dimensión es exacto; con impuestos queda null (no se estima).
 */
export function calculateRows (facts: readonly DimensionFacts[], salesTaxMinor: bigint, targetMarginPct: number | null = null): ProfitRowCalc[] {
  const exact = salesTaxMinor === 0n
  const rows = facts.map((fact): ProfitRowCalc => {
    const revenueExTax = exact ? fact.saleNetMinor - fact.refundExTaxMinor : null
    const known = fact.saleUnknownQty <= 0 && fact.returnUnknownQty <= 0
    const cost = known ? fact.saleCostMinor - fact.returnCostMinor : null
    const outcome = grossOutcome(revenueExTax, cost)
    const units = fact.saleUnits - fact.refundUnits
    const verdict = classifyOutcome(outcome, targetMarginPct, units)

    return {
      key: fact.key,
      units,
      revenueExTax,
      cost,
      profit: outcome.profit,
      marginPct: outcome.marginPct,
      markupPct: outcome.markupPct,
      profitSharePct: null,
      unknownCostUnits: Math.round(fact.saleUnknownQty),
      saleUnits: fact.saleUnits,
      saleCost: fact.saleUnknownQty - fact.extraSaleUnknownQty <= 0 ? fact.saleCostMinor - fact.extraSaleCostMinor : null,
      belowCost: verdict === 'LOSS',
      verdict
    }
  })
  const totalProfit = rows.reduce((sum, row) => sum + (row.profit ?? 0n), 0n)

  for (const row of rows) row.profitSharePct = row.profit === null ? null : percentOf(row.profit, totalProfit)

  return rows
}

/** Orden en servidor: los null van al final; desempate por clave para que la paginación sea estable. */
export function sortRows (rows: readonly ProfitRowCalc[], order: Order): ProfitRowCalc[] {
  const value = (row: ProfitRowCalc): bigint | number | null => order.startsWith('PROFIT') ? row.profit : row.marginPct
  const desc = order.endsWith('DESC')

  return [...rows].sort((a, b) => {
    const x = value(a)
    const y = value(b)

    if (x === null && y === null) return a.key.localeCompare(b.key)
    if (x === null) return 1
    if (y === null) return -1
    if (x === y) return a.key.localeCompare(b.key)

    return (x < y ? -1 : 1) * (desc ? -1 : 1)
  })
}

/** Cobertura por importe a nivel de dimensión: ingreso de las filas con costo completo / ingreso de las filas con ingreso positivo. */
export function amountCoverage (rows: readonly ProfitRowCalc[]): number | null {
  let known = 0n
  let all = 0n

  for (const row of rows) {
    if (row.revenueExTax === null || row.revenueExTax <= 0n) continue
    all += row.revenueExTax
    if (row.cost !== null) known += row.revenueExTax
  }

  return percentOf(known, all)
}
