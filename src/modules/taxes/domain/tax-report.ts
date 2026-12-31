/**
 * TAX-2.7: reporte fiscal por tarifa. Función pura sobre filas agregadas de sale_tax_lines
 * (ventas concluidas en el rango) y, cuando existan, de las devoluciones por taxCode/rate.
 * Nunca recalcula desde el catálogo: el catálogo solo aporta etiqueta y familia.
 */
import {
 colombiaCivilDate, isTaxCode, TAX_CATALOG, type TaxCategory, type TaxFamily
} from './tax-catalog'

/**
 * R3.03 (RPT-11): familia del REPORTE. El catálogo agrupa la bolsa (tributo DIAN 22) con el INC de
 * consumo (DIAN 04) porque ambos van hoy a la misma cuenta por pagar; el formulario 310 los declara
 * en renglones distintos, así que el reporte los separa: tributo DIAN 22 → 'BOLSA'.
 */
export type TaxReportFamily = TaxFamily | 'BOLSA' | 'UNKNOWN'
export const BAG_DIAN_CODE = '22'
export const reportFamily = (category: Pick<TaxCategory, 'family' | 'dianCode'> | null): TaxReportFamily =>
  category == null ? 'UNKNOWN' : category.dianCode === BAG_DIAN_CODE ? 'BOLSA' : category.family

/** R9.06 (DAT-5): familia/tributo DIAN congelados en la venta; null/'' = venta anterior → catálogo actual. */
export interface FrozenTaxFamily {
  family?: string | null
  dianCode?: string | null
}
const blank = (value: unknown): boolean => value == null || String(value).trim() === ''

/** Familia del reporte: la congelada al vender si existe; si no, la del catálogo vigente (ventas viejas). */
export const frozenReportFamily = (row: { taxCode: unknown } & FrozenTaxFamily): TaxReportFamily =>
  !blank(row.family)
    ? reportFamily({ family: String(row.family) as TaxFamily, dianCode: (blank(row.dianCode) ? null : String(row.dianCode)) as TaxCategory['dianCode'] })
    : reportFamily(isTaxCode(row.taxCode) ? TAX_CATALOG[row.taxCode] : null)

export interface TaxAggregateRow extends FrozenTaxFamily {
  taxCode: string
  taxKind: string
  rate: number | string
  base: number | string | null
  tax: number | string | null
  saleCount?: number | string | null
}

export interface TaxReportRow {
  taxCode: string
  label: string
  family: TaxReportFamily
  kind: string
  rate: number
  salesBase: number
  salesTax: number
  refundBase: number
  refundTax: number
  netBase: number
  netTax: number
  saleCount: number
}

export interface TaxReport {
  from: string
  to: string
  /** false mientras las devoluciones no guarden base/impuesto por taxCode/rate (ver tax-report.query.ts). */
  refundsIncluded: boolean
  rows: TaxReportRow[]
  totals: { netBase: number, netTax: number, byFamily: Array<{ family: string, netTax: number }> }
  /** R3.03: cuadre contra el diario (solo en la query GraphQL; null si no se pudo leer el diario). */
  reconciliation?: TaxReconciliation | null
  /** R5.04: ventas por unidad de negocio (solo en la query GraphQL; null si no se pudo leer). */
  byActivity?: TaxActivityRow[] | null
  /** D-13: NO_GRAVADO sin clasificar (solo en la query GraphQL; null si no se pudo leer). */
  unclassified?: TaxUnclassifiedSummary | null
}

/** R5.04: etiqueta de las líneas vendidas sin `eaId` (ventas históricas o categorías sin actividad). */
export const NO_ACTIVITY_LABEL = 'Sin actividad'
/** H3: fila del impuesto del domicilio propio (no pertenece a ninguna actividad). */
export const DELIVERY_ACTIVITY_LABEL = 'Domicilio'
/** H3: fila (negativa) de las devoluciones del periodo (sale_refund_items no guarda la actividad). */
export const REFUNDS_ACTIVITY_LABEL = 'Devoluciones'

/** Origen de la fila de `byActivity`: mercancía por actividad, domicilio o devoluciones. */
export type TaxActivityConcept = 'ACTIVITY' | 'DELIVERY' | 'REFUND'

/** Fila agregada de product_models_sold (snapshot de la línea) por actividad y tarifa. */
export interface TaxActivityAggregateRow extends TaxAggregateRow {
  eaId: string | null
}

/**
 * R5.04 (MUL-3): base e impuesto por actividad y tarifa. Filas `ACTIVITY` = mercancía (snapshot de cada
 * línea); H3: más una fila `DELIVERY` (domicilio propio gravado) y una `REFUND` negativa (devoluciones del
 * periodo, misma regla que el reporte), para que Σ salesBase/salesTax = `totals.netBase/netTax`.
 */
export interface TaxActivityRow {
  concept: TaxActivityConcept
  eaId: string | null
  activityCode: string | null
  activityName: string
  taxCode: string
  label: string
  family: TaxReportFamily
  rate: number
  salesBase: number
  salesTax: number
  saleCount: number
}

/** Conceptos contables de impuestos por pagar (accounting/domain/chart.ts; 2408 y 2495 por defecto). */
export type TaxPayableConcept = 'TAX_PAYABLE_VAT' | 'TAX_PAYABLE_INC'

/**
 * Familias del reporte que el diario acredita en cada concepto (posting-rules.ts taxByFamily): la
 * bolsa va con el INC mientras no exista un concepto contable propio (TAX_PAYABLE_BAG bloqueado).
 */
export const TAX_PAYABLE_FAMILIES: Readonly<Record<TaxPayableConcept, readonly TaxReportFamily[]>> = {
  TAX_PAYABLE_VAT: ['IVA'],
  TAX_PAYABLE_INC: ['INC', 'BOLSA']
}

/** Movimiento neto (crédito − débito, centavos) de la cuenta mapeada a cada concepto en el periodo. */
export interface TaxLedgerMovement {
  concept: TaxPayableConcept
  accountCode: string | null
  netCreditMinor: bigint
}

export interface TaxReconciliationLine {
  concept: TaxPayableConcept
  accountCode: string | null
  families: TaxReportFamily[]
  reportNetTax: number
  ledgerNetTax: number
  /** reportNetTax − ledgerNetTax. */
  difference: number
  /**
   * H6: impuesto de ventas cobradas en otro periodo (el reporte va por fecha de venta, el diario por
   * fecha de pago): + ventas del periodo cobradas fuera, − cobros del periodo de ventas de otro. null si no se leyó.
   */
  timingAdjustment: number | null
  /** difference − timingAdjustment; null si no se leyó el ajuste. */
  unexplainedDifference: number | null
}

export interface TaxReconciliation {
  lines: TaxReconciliationLine[]
  balanced: boolean
  explanation: string | null
  /** C4: advertencia cuando el diario no permite comparar por concepto (p. ej. conceptos con la misma cuenta). */
  warning: string | null
}

/** H6: impuesto (pesos, con signo) por taxCode de ventas cuyo periodo de venta y de pago difieren. */
export interface TaxTimingRow extends FrozenTaxFamily {
  taxCode: string
  tax: number | string | null
}

export const TAX_RECONCILIATION_EXPLANATION =
  'El diario contabiliza el impuesto al confirmar el pago: una diferencia suele venir de ventas concluidas sin pago ' +
  'confirmado (no contabilizadas), ventas o devoluciones registradas antes de activar la contabilidad o el motor de ' +
  'impuestos, asientos manuales, cambios en la cuenta asignada al concepto o ventas cobradas en otro periodo (el ' +
  'reporte toma la fecha de la venta y el diario la del pago: una venta del 31 cobrada el 1 cae en meses distintos).'

export const TAX_RECONCILIATION_SHARED_ACCOUNT_WARNING =
  'Los conceptos de IVA e INC comparten la misma cuenta en el diario: cada línea muestra el movimiento total de la ' +
  'cuenta; compare la suma del reporte con ese total.'

/**
 * R3.03 (RPT-11): compara, por concepto contable, el impuesto neto del reporte (familias del
 * concepto) con el movimiento neto de su cuenta en el diario en los MISMOS días civiles de Colombia.
 */
export function reconcileTaxReport (
  report: Pick<TaxReport, 'rows'>,
  ledger: readonly TaxLedgerMovement[],
  timing: readonly TaxTimingRow[] | null = null
): TaxReconciliation {
  const lines = (Object.keys(TAX_PAYABLE_FAMILIES) as TaxPayableConcept[]).map(concept => {
    const families = [...TAX_PAYABLE_FAMILIES[concept]]
    const reportMinor = report.rows
      .filter(r => families.includes(r.family))
      .reduce((sum, r) => sum + Math.round(r.netTax * 100), 0)
    const movement = ledger.find(m => m.concept === concept)
    const ledgerMinor = Number(movement?.netCreditMinor ?? 0n)
    const timingMinor = timing == null
      ? null
      : timing.filter(row => families.includes(frozenReportFamily(row))).reduce((sum, row) => sum + cents(row.tax), 0)

    return {
      concept,
      accountCode: movement?.accountCode ?? null,
      families,
      reportNetTax: money(reportMinor),
      ledgerNetTax: money(ledgerMinor),
      difference: money(reportMinor - ledgerMinor),
      timingAdjustment: timingMinor == null ? null : money(timingMinor),
      unexplainedDifference: timingMinor == null ? null : money(reportMinor - ledgerMinor - timingMinor)
    }
  })
  const balanced = lines.every(l => l.difference === 0)
  // C4: dos conceptos mapeados a la misma cuenta reciben cada uno el movimiento total de esa cuenta.
  const codes = lines.map(l => l.accountCode).filter((code): code is string => code != null)
  const warning = new Set(codes).size < codes.length ? TAX_RECONCILIATION_SHARED_ACCOUNT_WARNING : null

  return { lines, balanced, explanation: balanced ? null : TAX_RECONCILIATION_EXPLANATION, warning }
}

/** Montos DECIMAL(14,2) sumados en centavos para no arrastrar error de coma flotante. */
const cents = (value: unknown): number => {
  // NULL (SUM sin filas) = 0; cualquier otro valor no numérico es un dato corrupto: falla en vez de reportar 0.
  if (value == null) return 0
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value)

  if (!Number.isFinite(n)) throw new Error(`TAX_REPORT_INVALID_AMOUNT: ${String(value)}`)

  return Math.round(n * 100)
}
const money = (c: number): number => c / 100
/** R9.06: la familia (congelada o del catálogo) es parte de la clave: un código recategorizado no mezcla familias. */
const keyOf = (row: TaxAggregateRow): string =>
  `${row.taxCode}|${row.taxKind}|${Number(row.rate)}|${frozenReportFamily(row)}`

/**
 * Días civiles de Colombia [fromDate, toDate] (inclusivos) de los instantes recibidos.
 * Ventana inválida (to < from) → error: no se devuelve un reporte vacío engañoso.
 */
export const taxReportDays = (from: Date, to: Date): { fromDate: string, toDate: string } => {
  if (!(from instanceof Date) || Number.isNaN(from.getTime()) || !(to instanceof Date) || Number.isNaN(to.getTime())) {
    throw new Error('Rango de fechas inválido')
  }
  const fromDate = colombiaCivilDate(from)
  const toDate = colombiaCivilDate(to)

  if (toDate < fromDate) throw new Error('La fecha final es anterior a la inicial')

  return { fromDate, toDate }
}

export function buildTaxReport (input: {
  from: string
  to: string
  sales: readonly TaxAggregateRow[]
  refunds?: readonly TaxAggregateRow[] | null
}): TaxReport {
  const acc = new Map<string, { code: string, kind: string, rate: number, family: TaxReportFamily, sb: number, st: number, rb: number, rt: number, count: number }>()
  const slot = (row: TaxAggregateRow) => {
    const key = keyOf(row)
    let entry = acc.get(key)

    if (!entry) {
      entry = { code: String(row.taxCode), kind: String(row.taxKind), rate: Number(row.rate), family: frozenReportFamily(row), sb: 0, st: 0, rb: 0, rt: 0, count: 0 }
      acc.set(key, entry)
    }

    return entry
  }

  for (const row of input.sales) {
    const entry = slot(row)

    entry.sb += cents(row.base)
    entry.st += cents(row.tax)
    entry.count += Number(row.saleCount ?? 0) || 0
  }
  for (const row of input.refunds ?? []) {
    const entry = slot(row)

    entry.rb += cents(row.base)
    entry.rt += cents(row.tax)
  }

  const rows: TaxReportRow[] = [...acc.values()]
    .sort((a, b) => a.code.localeCompare(b.code) || a.rate - b.rate || a.kind.localeCompare(b.kind) || a.family.localeCompare(b.family))
    .map(e => {
      const category = isTaxCode(e.code) ? TAX_CATALOG[e.code] : null

      return {
        taxCode: e.code,
        label: category?.label ?? e.code,
        family: e.family,
        kind: e.kind,
        rate: e.rate,
        salesBase: money(e.sb),
        salesTax: money(e.st),
        refundBase: money(e.rb),
        refundTax: money(e.rt),
        netBase: money(e.sb - e.rb),
        netTax: money(e.st - e.rt),
        saleCount: e.count
      }
    })
  const byFamily = new Map<string, number>()
  let netBase = 0
  let netTax = 0

  for (const r of rows) {
    const nb = Math.round(r.netBase * 100)
    const nt = Math.round(r.netTax * 100)

    netBase += nb
    netTax += nt
    byFamily.set(r.family, (byFamily.get(r.family) ?? 0) + nt)
  }

  return {
    from: input.from,
    to: input.to,
    refundsIncluded: input.refunds != null,
    rows,
    totals: {
      netBase: money(netBase),
      netTax: money(netTax),
      byFamily: [...byFamily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([family, c]) => ({ family, netTax: money(c) }))
    }
  }
}

/** H3: fila de domicilio o devoluciones (sign = -1 para devoluciones); sin montos → se omite. */
const conceptRows = (rows: readonly TaxAggregateRow[] | undefined, concept: 'DELIVERY' | 'REFUND', activityName: string, sign: 1 | -1): TaxActivityRow[] =>
  (rows ?? []).filter(row => cents(row.base) !== 0 || cents(row.tax) !== 0).map(row => {
    const category = isTaxCode(row.taxCode) ? TAX_CATALOG[row.taxCode] : null

    return {
      concept,
      eaId: null,
      activityCode: null,
      activityName,
      taxCode: String(row.taxCode),
      label: category?.label ?? String(row.taxCode),
      family: frozenReportFamily(row),
      rate: Number(row.rate),
      salesBase: money(sign * cents(row.base)),
      salesTax: money(sign * cents(row.tax)),
      saleCount: Number(row.saleCount ?? 0) || 0
    }
  }).sort((a, b) => a.taxCode.localeCompare(b.taxCode) || a.rate - b.rate)

/**
 * R5.04: filas por actividad (sumas en centavos); sin `eaId` → "Sin actividad". Orden: actividad, tarifa.
 * H3: al final, domicilio y devoluciones (negativas) del mismo periodo.
 */
export const buildActivityRows = (
  rows: readonly TaxActivityAggregateRow[],
  activities: ReadonlyMap<string, { code: string, name: string }>,
  extra: { delivery?: readonly TaxAggregateRow[], refunds?: readonly TaxAggregateRow[] } = {}
): TaxActivityRow[] => [...rows.map((row): TaxActivityRow => {
  const eaId = row.eaId ?? null
  const activity = eaId ? activities.get(eaId) ?? null : null
  const category = isTaxCode(row.taxCode) ? TAX_CATALOG[row.taxCode] : null

  return {
    concept: 'ACTIVITY',
    eaId,
    activityCode: activity?.code ?? null,
    activityName: eaId ? activity?.name ?? eaId : NO_ACTIVITY_LABEL,
    taxCode: String(row.taxCode),
    label: category?.label ?? String(row.taxCode),
    family: frozenReportFamily(row),
    rate: Number(row.rate),
    salesBase: money(cents(row.base)),
    salesTax: money(cents(row.tax)),
    saleCount: Number(row.saleCount ?? 0) || 0
  }
}).sort((a, b) => (a.eaId == null ? 1 : 0) - (b.eaId == null ? 1 : 0) ||
  (a.activityCode ?? '').localeCompare(b.activityCode ?? '') || a.taxCode.localeCompare(b.taxCode) || a.rate - b.rate),
...conceptRows(extra.delivery, 'DELIVERY', DELIVERY_ACTIVITY_LABEL, 1),
...conceptRows(extra.refunds, 'REFUND', REFUNDS_ACTIVITY_LABEL, -1)]

/** D-13 (RT-03-04): etiqueta de las líneas NO_GRAVADO vendidas sin clasificar (taxSource UNCLASSIFIED). */
export const UNCLASSIFIED_LABEL = 'Sin clasificar'

/**
 * D-13: líneas vendidas como NO_GRAVADO por falta de clasificación (D-9), separadas del NO_GRAVADO legal.
 * Ventas del periodo (sin devoluciones: sale_refund_items no guarda el origen). Ventas viejas (null) no cuentan.
 */
export interface TaxUnclassifiedSummary {
  label: string
  base: number
  lineCount: number
  saleCount: number
}

export const buildUnclassifiedSummary = (row: { base?: unknown, lineCount?: unknown, saleCount?: unknown } | null | undefined): TaxUnclassifiedSummary => ({
  label: UNCLASSIFIED_LABEL,
  base: money(cents(row?.base)),
  lineCount: Number(row?.lineCount ?? 0) || 0,
  saleCount: Number(row?.saleCount ?? 0) || 0
})
