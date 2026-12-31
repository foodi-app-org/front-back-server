import type { LineTax, LineTaxDetail } from 'exact-cart-totals'

import { ResolvedLineTax } from './resolve-line-tax'
import { isTaxCode, TAX_CATALOG } from './tax-catalog'

/** Versión de la regla fiscal con la que se registró la venta (orders_statuses.taxEngineVersion). */
export const TAX_ENGINE_VERSION = 1

/** Columnas fiscales de product_models_sold (TAX-2.3). `taxCode` = código EFECTIVO resuelto al vender. */
export interface SoldTaxSnapshot {
  taxCode: string
  taxKind: 'PERCENT' | 'PER_UNIT'
  taxRate: number
  taxIncluded: boolean
  taxBase: number
  taxAmount: number
  taxAmountPerUnit: number | null
  /** R5.04: unidad de negocio (eaId de la categoría) al vender; null = "Sin actividad". */
  eaId?: string | null
  /** R9.06 (DAT-5): familia y tributo DIAN del catálogo AL VENDER (congelados para el reporte histórico). */
  taxFamily?: string | null
  taxDianCode?: string | null
  /** D-13 (RT-03-04): nivel del que salió el código (TaxSource); null = venta anterior a la columna. */
  taxSource?: string | null
}

/**
 * R9.06 (DAT-5): familia y código DIAN vigentes del código efectivo, para congelarlos en la fila vendida
 * (product_models_sold.taxFamily/taxDianCode) y en sale_tax_lines (family/dianCode). Código desconocido → null.
 */
export const frozenTaxCategory = (code: unknown): { taxFamily: string | null, taxDianCode: string | null } =>
  isTaxCode(code) ? { taxFamily: TAX_CATALOG[code].family, taxDianCode: TAX_CATALOG[code].dianCode } : { taxFamily: null, taxDianCode: null }

/** Entrada `tax` del motor desde el impuesto resuelto contra el catálogo (solo al vender). */
export const toEngineTax = (resolved: ResolvedLineTax): LineTax => ({
  code: resolved.code,
  kind: resolved.kind,
  rate: resolved.rate,
  amountPerUnit: resolved.kind === 'PER_UNIT' ? resolved.amountPerUnit ?? 0 : null,
  included: resolved.included,
  deductible: resolved.deductible
})

/** Snapshot a persistir: regla resuelta + base/impuesto calculados por el motor para la línea. */
export const toSoldTaxSnapshot = (tax: LineTax, detail: LineTaxDetail): SoldTaxSnapshot => ({
  taxCode: detail.code,
  taxKind: detail.kind,
  taxRate: detail.rate,
  taxIncluded: detail.included,
  taxBase: detail.base,
  taxAmount: detail.amount,
  taxAmountPerUnit: tax.kind === 'PER_UNIT' ? Number(tax.amountPerUnit ?? 0) : null
})

const truthy = (value: unknown): boolean => value === true || value === 1 || value === '1' || value === 'true'

/**
 * `tax` del motor desde el snapshot de una fila vendida (product_models_sold), para verificar
 * una venta persistida con taxEngineVersion ≥ 1. Nunca lee el catálogo ni `vat`.
 * null si la línea se vendió sin impuesto (taxKind vacío).
 */
export const soldLineTax = (row: Record<string, unknown> | null | undefined): LineTax | null => {
  if (!row || row.taxKind == null || row.taxKind === '') return null
  const kind = String(row.taxKind)

  if (kind !== 'PERCENT' && kind !== 'PER_UNIT') throw new Error(`Snapshot fiscal inválido: taxKind=${kind}`)
  if (typeof row.taxCode !== 'string' || !row.taxCode) throw new Error('Snapshot fiscal inválido: taxCode vacío')

  return {
    code: row.taxCode,
    kind,
    rate: row.taxRate as string | number,
    amountPerUnit: kind === 'PER_UNIT' ? (row.taxAmountPerUnit as string | number) : null,
    included: truthy(row.taxIncluded)
  }
}

/** La venta se registró con snapshot fiscal (taxEngineVersion ≥ 1). Sin versión → modo antiguo. */
export const hasTaxSnapshot = (header: { taxEngineVersion?: unknown } | null | undefined): boolean =>
  Number(header?.taxEngineVersion ?? 0) >= TAX_ENGINE_VERSION

/**
 * Líneas persistidas listas para computePersistedSaleTotals: con `tax` del snapshot de cada fila
 * vendida y `taxAdded` = taxAddedTotal de la cabecera. Ventas sin versión: líneas intactas y sin
 * taxAdded (exactamente como antes; nunca se lee vat/taxCode de ProductSold).
 */
export function withPersistedLineTax<T extends object> (
  lines: readonly T[],
  header: { taxEngineVersion?: unknown; taxAddedTotal?: unknown },
  soldRow: (line: T) => Record<string, unknown> | null | undefined
): { lines: T[]; taxAdded?: unknown } {
  if (!hasTaxSnapshot(header)) return { lines: [...lines] }

  return {
    lines: lines.map(line => {
      const tax = soldLineTax(soldRow(line))

      return tax ? { ...line, tax } : line
    }),
    taxAdded: header.taxAddedTotal ?? '0'
  }
}

/**
 * R5.04 (MUL-4): `eaId` de cada fila del desglose por tarifa. sale_tax_lines es único por
 * (saleId, taxCode, taxKind, rate), así que una tarifa compartida por varias actividades no se parte:
 * la fila lleva la actividad solo si TODAS sus líneas la comparten; mixta o sin líneas (p. ej. solo
 * domicilio) → null. El reporte por actividad se calcula desde las líneas vendidas, no desde aquí.
 */
export const taxRowsWithActivity = <R extends { code: string }>(
  rows: readonly R[],
  lines: ReadonlyArray<{ code: string, eaId: string | null | undefined }>
): Array<R & { eaId: string | null }> => rows.map(row => {
  const ids = new Set(lines.filter(line => line.code === row.code).map(line => line.eaId ?? null))
  const [only] = [...ids]

  return { ...row, eaId: ids.size === 1 ? only ?? null : null }
})
