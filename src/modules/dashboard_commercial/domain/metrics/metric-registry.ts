import { divideHalfUp } from '../../../sales/domain/sales-indicators'
import type {
  Accumulators, ChartKind, CostAcc, MetricDefinition, MetricGroup, MetricSourceId, MetricUnit, RawValue, SalesAcc, UnavailableMetric
} from './metric-types'
import {
 emptyCost, emptyPurchases, emptySales
} from './metric-types'

/**
 * Registro ÚNICO de métricas: una entrada por métrica (id estable, grupo, unidad, fuentes y fórmula).
 * Las derivadas se calculan desde acumulados del intervalo/periodo, nunca promediando porcentajes.
 * Agregar una métrica = una entrada aquí (+ una fuente nueva solo si hace falta). Ninguna se llama
 * «utilidad neta», «margen operativo» ni EBITDA: la utilidad es BRUTA (ingreso sin impuestos + domicilios
 * del comercio − costo de ventas), la misma del estado de resultados.
 */

/** Porcentaje con 2 decimales, half-up, desde importes exactos. null con denominador ≤ 0. */
export const percentOf = (numerator: bigint, denominator: bigint): number | null =>
  denominator <= 0n ? null : Number(divideHalfUp(numerator * 10000n, denominator)) / 100

const sales = (a: Accumulators): SalesAcc => a.sales ?? emptySales()
const cost = (a: Accumulators): CostAcc => a.cost ?? emptyCost()
const purchases = (a: Accumulators) => a.purchases ?? emptyPurchases()
/** Costo neto determinable: ninguna unidad vendida ni devuelta quedó sin costo, o las que hubo se anularon (null ≠ 0). */
const costKnown = (c: CostAcc): boolean => c.netKnown === true || c.saleUnknownQty <= 0 && c.returnUnknownQty <= 0
const netSales = (s: SalesAcc): bigint => s.gross - s.refunds
const revenueExTax = (s: SalesAcc): bigint => netSales(s) - s.tax
const netCogs = (a: Accumulators): bigint | null => { const c = cost(a)

 return costKnown(c) ? c.saleCost - c.returnCost + c.purchaseAdjustment : null }
/** Ingreso operacional neto del estado de resultados: productos + domicilio del comercio, sin impuestos. */
const operatingRevenue = (a: Accumulators): bigint => revenueExTax(sales(a)) + (a.delivery ?? 0n)
/** Lo que dejan los productos, sin el domicilio. */
const productProfit = (a: Accumulators): bigint | null => { const c = netCogs(a)

 return c === null ? null : revenueExTax(sales(a)) - c }
const grossProfit = (a: Accumulators): bigint | null => { const p = productProfit(a)

 return p === null ? null : p + (a.delivery ?? 0n) }
const define = (
  id: string, group: MetricGroup, unit: MetricUnit, additive: boolean, chart: ChartKind, negativeIsBad: boolean,
  requires: readonly MetricSourceId[], label: string, description: string, compute: (acc: Accumulators) => RawValue
): MetricDefinition => ({ id, group, unit, additive, chart, negativeIsBad, requires, label, description, compute })
const DEFINITIONS: readonly MetricDefinition[] = [
  // VENTAS
  define('gross_sales', 'SALES', 'MONEY', true, 'AREA', false, ['sales'], 'Ventas brutas',
    'Mercancía vendida después de descuentos y antes de devoluciones, de las ventas concluidas del periodo. Incluye el impuesto cobrado; no incluye propina ni domicilio. Una venta corregida cuenta una vez, con su valor final: la diferencia queda en la fecha de la corrección.',
    a => sales(a).gross),
  define('net_sales', 'SALES', 'MONEY', true, 'AREA', true, ['sales'], 'Ventas netas',
    'Ventas brutas menos las devoluciones confirmadas en el periodo. Puede ser negativa si se devuelve más de lo que se vende.',
    a => netSales(sales(a))),
  define('revenue_ex_tax', 'SALES', 'MONEY', true, 'AREA', true, ['sales'], 'Ingreso sin impuestos',
    'Ventas netas menos los impuestos recaudados (IVA/INC incluido y agregado, neto del impuesto devuelto). Solo productos: el domicilio va aparte.',
    a => revenueExTax(sales(a))),
  define('delivery_income', 'SALES', 'MONEY', true, 'BAR', false, ['delivery'], 'Domicilios del comercio',
    'Domicilios que cobró el comercio para sí, sin su impuesto. No incluye los que cobra para un tercero ni los que el cliente paga directo al domiciliario. El pago al mensajero va en gastos.',
    a => a.delivery ?? 0n),
  define('discounts', 'SALES', 'MONEY', true, 'BAR', false, ['sales'], 'Descuentos',
    'Descuentos otorgados en las ventas concluidas del periodo.', a => sales(a).discounts),
  define('refunds', 'SALES', 'MONEY', true, 'BAR', false, ['sales'], 'Devoluciones',
    'Devoluciones confirmadas en el periodo (por fecha de confirmación, aunque la venta sea de otro periodo). No son pérdidas. No incluye las correcciones de ventas.', a => sales(a).refunds),
  define('sale_corrections', 'SALES', 'MONEY', true, 'BAR', false, ['sales'], 'Correcciones de ventas',
    'Diferencia entre lo corregido y lo registrado antes, en las ventas cuyo contenido se corrigió en el periodo. Ya está incluida en las ventas brutas y netas.',
    a => sales(a).corrections),
  define('corrected_sales', 'SALES', 'COUNT', true, 'BAR', false, ['sales'], 'Ventas corregidas',
    'Correcciones de contenido aplicadas en el periodo. No cuenta los cambios de medio de pago.', a => sales(a).corrected),
  define('orders', 'SALES', 'COUNT', true, 'BAR', false, ['sales'], 'Pedidos',
    'Ventas concluidas creadas en el periodo, devueltas o no. Una venta corregida cuenta una vez.', a => sales(a).orders),
  define('units_sold', 'SALES', 'COUNT', true, 'BAR', false, ['sales'], 'Unidades vendidas',
    'Unidades de producto vendidas en las ventas concluidas del periodo.', a => sales(a).units),
  define('average_ticket', 'SALES', 'MONEY', false, 'LINE', false, ['sales'], 'Ticket promedio bruto',
    'Ventas brutas del intervalo divididas entre sus pedidos. En el periodo se calcula con los acumulados, no promediando intervalos. Sin cifra cuando no hay pedidos o las correcciones dejan el bruto en negativo.',
    a => sales(a).orders === 0 || sales(a).gross < 0n ? null : divideHalfUp(sales(a).gross, BigInt(sales(a).orders))),
  // IMPUESTOS
  define('tax_collected', 'TAXES', 'MONEY', true, 'BAR', false, ['sales'], 'Impuestos recaudados',
    'Impuesto sobre la mercancía cobrado a los clientes (incluido y agregado) menos el impuesto devuelto en el periodo. Se usa la tarifa vigente el día de cada venta.',
    a => sales(a).tax),
  // COSTOS
  define('cogs', 'COSTS', 'MONEY', true, 'AREA', false, ['cost'], 'Costo de ventas',
    'Costo congelado al vender de las unidades vendidas en el periodo. Vacío si alguna unidad se vendió sin costo conocido.',
    a => { const c = cost(a)

 return c.saleUnknownQty > 0 ? null : c.saleCost }),
  define('cost_recovered_by_refunds', 'COSTS', 'MONEY', true, 'BAR', false, ['cost'], 'Costo recuperado por devoluciones',
    'Costo congelado de las unidades devueltas, reconocido en el periodo en que se confirma la devolución. Vacío si alguna devolución no tiene costo conocido.',
    a => { const c = cost(a)

 return c.returnUnknownQty > 0 ? null : c.returnCost }),
  define('net_cogs', 'COSTS', 'MONEY', true, 'AREA', false, ['cost'], 'Costo de ventas neto',
    'Costo de ventas menos el costo recuperado por devoluciones, más o menos las diferencias del precio de compra de lo ya vendido. Vacío si hay unidades sin costo conocido.', a => netCogs(a)),
  define('purchase_cost_adjustments', 'COSTS', 'MONEY', true, 'BAR', false, ['cost'], 'Ajustes por precio de compra',
    'Diferencia de costo de productos ya vendidos cuando la factura del proveedor llega con otro precio, o por una nota crédito o devolución al proveedor. Positivo: costaron más. Se reconoce el día en que se registra.',
    a => cost(a).purchaseAdjustment),
  define('courier_cost', 'COSTS', 'MONEY', true, 'BAR', false, ['courier'], 'Costo de mensajeros',
    'Lo que indicaste al vender que te cuesta el mensajero, sin los domicilios cancelados. Es informativo: no se resta de la utilidad bruta, el pago se registra en gastos.',
    a => a.courier?.cost ?? 0n),
  define('couriers_without_cost', 'COSTS', 'COUNT', true, 'BAR', true, ['courier'], 'Domicilios externos sin costo',
    'Domicilios que hizo un mensajero externo por tu cuenta y no tienen indicado cuánto te cuesta.',
    a => a.courier?.missing ?? 0),
  define('net_cogs_known', 'COSTS', 'MONEY', true, 'AREA', false, ['cost'], 'Costo neto de lo que tiene costo',
    'Costo de ventas neto solo de las unidades con costo conocido, con los ajustes por precio de compra. No incluye las unidades sin costo.',
    a => { const c = cost(a)

 return c.saleCost - c.returnCost + c.purchaseAdjustment }),
  define('cost_coverage_units', 'COSTS', 'PERCENT', false, 'LINE', false, ['cost'], 'Cobertura de costo (unidades)',
    'Porcentaje de las unidades costeadas vendidas que tienen costo conocido. En platillos con receta cuenta las cantidades de los insumos.',
    a => { const c = cost(a)

 return c.saleQty <= 0 ? null : Math.round(((c.saleQty - c.saleUnknownQty) / c.saleQty) * 10000) / 100 }),
  // RENTABILIDAD
  define('gross_profit', 'PROFITABILITY', 'MONEY', true, 'AREA', true, ['sales', 'cost', 'delivery'], 'Utilidad bruta',
    'Ingreso sin impuestos más los domicilios del comercio, menos el costo de ventas neto. Es la del estado de resultados. No descuenta gastos, nómina ni arriendo: no es utilidad neta. Vacía si hay unidades sin costo.',
    a => grossProfit(a)),
  define('gross_margin', 'PROFITABILITY', 'PERCENT', false, 'LINE', true, ['sales', 'cost', 'delivery'], 'Margen bruto',
    'Utilidad bruta ÷ (ingreso sin impuestos + domicilios del comercio). En el periodo se calcula con los acumulados, nunca promediando intervalos.',
    a => { const p = grossProfit(a)

 return p === null ? null : percentOf(p, operatingRevenue(a)) }),
  define('markup', 'PROFITABILITY', 'PERCENT', false, 'LINE', true, ['sales', 'cost'], 'Margen sobre costo (markup)',
    'Utilidad de los productos (sin domicilios) ÷ costo de ventas neto. Es distinto del margen: mide cuánto se gana sobre lo que costó.',
    a => { const p = productProfit(a); const c = netCogs(a)

 return p === null || c === null ? null : percentOf(p, c) }),
  define('avg_profit_per_sale', 'PROFITABILITY', 'MONEY', false, 'LINE', true, ['sales', 'cost', 'delivery'], 'Utilidad promedio por venta',
    'Utilidad bruta ÷ pedidos del intervalo. Vacía si hay unidades sin costo o no hubo pedidos.',
    a => { const p = grossProfit(a); const n = sales(a).orders

 return p === null || n === 0 ? null : divideHalfUp(p, BigInt(n)) }),
  // PÉRDIDAS
  define('inventory_write_offs', 'LOSSES', 'MONEY', true, 'BAR', false, ['writeOffs'], 'Mermas por ajustes de inventario',
    'Pérdidas de inventario registradas con ajustes a la baja (asiento 519530) por fecha contable. No separa vencimientos, deterioros ni robo: el motivo es texto libre.',
    a => a.writeOffs ?? 0n),
  // COMPRAS (una compra no es gasto del periodo ni se resta de las ventas)
  define('purchases_gross', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Compras brutas',
    'Facturas de proveedor contabilizadas en el periodo (por fecha contable), con impuestos. Una compra no es un gasto ni se resta de las ventas.',
    a => purchases(a).invoiceTotal),
  define('supplier_credit_notes', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Notas crédito de proveedores',
    'Notas crédito de proveedor contabilizadas en el periodo (por fecha contable).', a => purchases(a).creditTotal),
  define('purchases_net', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Compras netas',
    'Compras brutas menos notas crédito de proveedores.', a => purchases(a).invoiceTotal - purchases(a).creditTotal),
  define('purchase_tax', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Impuestos en compras',
    'Impuesto de las facturas de proveedor menos el de sus notas crédito.', a => purchases(a).invoiceTax - purchases(a).creditTax),
  define('purchase_vat_deductible', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'IVA descontable de compras y gastos',
    'IVA que se puede descontar: facturas de proveedor y gastos, menos notas crédito y anulaciones (cada una en su fecha contable).', a => purchases(a).vatDeductible),
  define('goods_received', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Mercancía recibida',
    'Costo de la mercancía recibida en bodega en el periodo (recepciones contabilizadas, por fecha contable). Puede diferir de lo facturado.',
    a => purchases(a).received),
  define('supplier_payments', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Pagos a proveedores',
    'Pagos a proveedores contabilizados en el periodo (por fecha contable), incluidos los anticipos.', a => purchases(a).paid),
  define('supplier_advances_unapplied', 'PURCHASES', 'MONEY', true, 'BAR', false, ['purchases'], 'Anticipos sin aplicar',
    'Parte de los pagos del periodo que a hoy no se ha aplicado a facturas (monto − aplicado). Es el saldo de hoy, no el del día del pago.',
    a => purchases(a).paid - purchases(a).paidApplied)
]
/** Métricas que se conocen pero hoy no se pueden calcular exactas, con el motivo (no se estiman). */
const UNAVAILABLE: readonly UnavailableMetric[] = [
  { id: 'cost_coverage_amount', reason: 'La cobertura por importe necesita el ingreso de cada línea vendida emparejado con su costo; el costo congelado no guarda el ingreso y el resumen por franja es solo de cantidades. Prorratear por unidades sería una estimación. Disponible por producto/categoría en getDashboardProfitability.' },
  { id: 'gross_profit_known', reason: 'Exige el ingreso de las unidades con costo conocido; el ingreso por unidad no es exacto (precios y descuentos distintos por línea), así que no se ofrece una utilidad parcial estimada. Usa net_cogs_known y cost_coverage_units.' },
  { id: 'gross_margin_known', reason: 'Depende de gross_profit_known, que no es exacta con los datos actuales.' },
  { id: 'below_cost_sales_count', reason: 'Requiere comparar, línea por línea, el ingreso sin impuestos (base fiscal tras el descuento) con el costo congelado; el resumen por franja no guarda ingreso por línea y recorrer las líneas del periodo no es barato en cada refresco. Revisa belowCost por producto en getDashboardProfitability.' },
  { id: 'below_cost_sales_loss', reason: 'Misma razón que below_cost_sales_count.' },
  { id: 'supplier_payables_balance', reason: 'Es un saldo puntual (cuentas por pagar a una fecha), no un flujo del periodo: no encaja como serie sumable. Se consulta en supplierPayables.' }
]
const BY_ID = new Map(DEFINITIONS.map(definition => [definition.id, definition]))
const UNAVAILABLE_BY_ID = new Map(UNAVAILABLE.map(entry => [entry.id, entry]))

export const metricCatalog = (): readonly MetricDefinition[] => DEFINITIONS
export const unavailableMetrics = (): readonly UnavailableMetric[] => UNAVAILABLE

export class MetricSelectionError extends Error {}

/** Valida los ids pedidos contra el registro (sin duplicados, en el orden pedido). */
export function resolveMetrics (ids: readonly string[]): MetricDefinition[] {
  const seen = new Set<string>()
  const out: MetricDefinition[] = []

  for (const raw of ids) {
    const id = String(raw ?? '').trim()

    if (seen.has(id)) continue
    seen.add(id)
    const definition = BY_ID.get(id)

    if (definition) { out.push(definition); continue }
    const unavailable = UNAVAILABLE_BY_ID.get(id)

    throw new MetricSelectionError(unavailable ? `La métrica «${id}» no está disponible: ${unavailable.reason}` : `Métrica desconocida: «${id}».`)
  }

  return out
}
