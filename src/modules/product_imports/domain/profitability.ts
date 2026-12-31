import { computeLineTax, formatMinor, minor } from 'exact-cart-totals'
import type { ResolvedLineTax } from '@modules/taxes/domain/resolve-line-tax'
import { TAX_CATALOG, TAX_CODES } from '@modules/taxes/domain/tax-catalog'

import {
 divideHalfUp, formatBasisPoints, formatSignedMinor
} from './money'
import {
 type CostLayer, foldName, type ImportAction, type ProfitStatus, type RowKind, type RowProfit, type RowState, type StockMode
} from './product-import'

/**
 * Tratamiento tributario de la venta del producto: NONE = el motor no aplica impuesto (comercio sin impuestos
 * activos o producto sin categoría fiscal en ningún nivel); UNKNOWN = no se pudo determinar (no se asume cero).
 */
export type TaxTreatment = { kind: 'NONE' } | { kind: 'TAX', tax: ResolvedLineTax } | { kind: 'UNKNOWN' }

export interface ProfitInput {
  /** Precio de venta que tendrá el producto (decimal canónico) o null. */
  salePrice: string | null
  unitCost: string | null
  /** Costo total con que una compra entra al inventario (base + IVA no recuperable), en centavos. Prevalece sobre `unitCost`. */
  purchaseCostMinor?: bigint | null
  /** Unidades que la fila trae para ingresar al inventario. */
  units: number
  tax: TaxTreatment
  layer: CostLayer | null
  /** Margen objetivo del comercio en puntos básicos; null = sin objetivo. */
  targetMarginBps: bigint | null
}

export const NO_TAX_LABEL = 'Sin impuesto'

/**
 * Rentabilidad de una fila, en centavos exactos (bigint) con el mismo motor con que se cobra la venta
 * (`computeLineTax`). Utilidad bruta = base de venta sin impuesto − costo; margen = utilidad / base (no es markup).
 * Sin precio, sin costo o sin tratamiento tributario determinable → UNKNOWN; nunca se asume cero.
 */
export function computeRowProfit (input: ProfitInput): RowProfit {
  const units = BigInt(Math.max(0, input.units))
  const priceMinor = input.salePrice === null ? null : minor(input.salePrice, 'salePrice')
  const purchaseCostMinor = units > 0n ? input.purchaseCostMinor ?? null : null
  const costMinor = purchaseCostMinor !== null ? divideHalfUp(purchaseCostMinor, units) : input.unitCost === null ? null : minor(input.unitCost, 'unitCost')
  let baseMinor: bigint | null = null
  let taxMinor: bigint | null = null
  let taxCode: string | null = null
  let taxLabel: string | null = null
  let taxRate: string | null = null
  let priceIncludesTax: boolean | null = null

  if (priceMinor !== null && input.tax.kind === 'NONE') {
    baseMinor = priceMinor
    taxMinor = 0n
    taxLabel = NO_TAX_LABEL
  } else if (priceMinor !== null && input.tax.kind === 'TAX') {
    const { tax } = input.tax

    try {
      const line = computeLineTax(formatMinor(priceMinor), { code: tax.code, kind: tax.kind, rate: tax.rate, amountPerUnit: tax.amountPerUnit ?? null, included: tax.included }, 1)

      baseMinor = line.baseMinor
      taxMinor = line.amountMinor
      taxCode = tax.code
      taxLabel = TAX_CATALOG[tax.code].label
      taxRate = tax.kind === 'PERCENT' ? String(tax.rate) : null
      priceIncludesTax = tax.included
    } catch {
      // P. ej. impuesto fijo por unidad mayor que el precio: el motor no admite base negativa → indeterminado.
      baseMinor = null
      taxMinor = null
    }
  }

  const layerValued = input.layer !== null && input.layer.valueMinor !== null && input.layer.qtyOnHand > 0
  let valuedMinor: bigint | null = costMinor

  if (layerValued && input.layer && input.layer.valueMinor !== null) {
    const onHand = BigInt(input.layer.qtyOnHand)

    // Promedio ponderado tras la entrada; sin costo en la fila el promedio vigente no cambia.
    valuedMinor = costMinor === null
      ? divideHalfUp(input.layer.valueMinor, onHand)
      : divideHalfUp(input.layer.valueMinor + (purchaseCostMinor ?? units * costMinor), onHand + units)
  }

  const grossMinor = baseMinor !== null && costMinor !== null ? baseMinor - costMinor : null
  const marginBps = grossMinor !== null && baseMinor !== null && baseMinor > 0n ? divideHalfUp(grossMinor * 10_000n, baseMinor) : null
  let status: ProfitStatus = 'UNKNOWN'

  if (grossMinor !== null && marginBps !== null) {
    if (grossMinor < 0n) status = 'LOSS'
    else if (grossMinor === 0n) status = 'ZERO'
    else if (input.targetMarginBps !== null && marginBps < input.targetMarginBps) status = 'BELOW_TARGET'
    else status = 'OK'
  }

  return {
    status,
    taxCode,
    taxLabel,
    taxRate,
    priceIncludesTax,
    salePrice: priceMinor === null ? null : formatMinor(priceMinor),
    saleBase: baseMinor === null ? null : formatMinor(baseMinor),
    taxAmount: taxMinor === null ? null : formatMinor(taxMinor),
    unitCost: costMinor === null ? null : formatMinor(costMinor),
    valuedUnitCost: valuedMinor === null ? null : formatMinor(valuedMinor),
    grossProfitUnit: status === 'UNKNOWN' || grossMinor === null ? null : formatSignedMinor(grossMinor),
    marginPercent: status === 'UNKNOWN' || marginBps === null ? null : formatBasisPoints(marginBps),
    investment: costMinor === null ? null : formatMinor(purchaseCostMinor ?? costMinor * units),
    potentialSale: priceMinor === null ? null : formatMinor(priceMinor * units),
    potentialProfit: status === 'UNKNOWN' || grossMinor === null ? null : formatSignedMinor(grossMinor * units)
  }
}

export interface NameCount { name: string, rows: number }
export interface TaxBucket { taxCode: string | null, label: string, rows: number, saleBase: string, taxAmount: string }

export interface ImportSummary {
  totalRows: number
  newRows: number
  existingRows: number
  duplicateRows: number
  ambiguousRows: number
  errorRows: number
  warningRows: number
  decisionRows: number
  skippedRows: number
  toCreate: number
  toUpdate: number
  unitsIn: number
  purchases: number
  unresolvedCategories: NameCount[]
  unresolvedSuppliers: NameCount[]
  investment: string
  potentialSale: string
  potentialProfit: string | null
  weightedMarginPercent: string | null
  lossRows: number
  unknownProfitRows: number
  taxDistribution: TaxBucket[]
  targetMarginPercent: string | null
  /** Todos los nombres distintos de categoría y proveedor del archivo, con su número de filas. */
  fileCategories: NameCount[]
  fileSuppliers: NameCount[]
  /** Categorías nuevas que se crearán al confirmar. */
  categoriesToCreate: number
  /** Filas que vincularán su producto con el proveedor. */
  supplierLinks: number
}

/** Lo mínimo de cada fila para el resumen (proyección de la tabla de filas). */
export interface SummaryFacts {
  kind: RowKind
  state: RowState
  action: ImportAction
  stockMode: StockMode
  errorCount: number
  warningCount: number
  unitsIn: number
  documentKey: string | null
  unresolvedCategory: string | null
  unresolvedSupplier: string | null
  /** Nombre de categoría y proveedor tal como vienen en la fila. */
  category: string | null
  supplier: string | null
  createCategory: boolean
  linkSupplier: boolean
  profit: RowProfit | null
}

const signedMinor = (text: string): bigint => (text.startsWith('-') ? -minor(text.slice(1), 'amount') : minor(text, 'amount'))
const countNames = (names: Map<string, NameCount>): NameCount[] =>
  [...names.values()].sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name, 'es'))

/**
 * Resumen del borrador. Los valores de dinero suman solo las filas que se van a procesar o que solo esperan una
 * decisión (READY y NEEDS_DECISION): las bloqueadas y omitidas no entran. Cada importe es el valor por unidad de la
 * fila por las unidades cuya entrada ya está decidida (OPENING o PURCHASE).
 * Margen ponderado = Σ utilidad / Σ base de venta, pesando cada fila por las unidades que entran; si la
 * importación no ingresa mercancía (solo catálogo), cada fila pesa una unidad.
 */
export function summarizeImport (rows: Iterable<SummaryFacts>, targetMarginBps: bigint | null): ImportSummary {
  const count = { total: 0, NEW: 0, EXISTING: 0, DUPLICATE_IN_FILE: 0, AMBIGUOUS: 0, error: 0, warning: 0, decision: 0, skipped: 0, create: 0, update: 0, loss: 0, unknown: 0 }
  let unitsIn = 0
  let investment = 0n
  let potentialSale = 0n
  let potentialProfit: bigint | null = null
  let lotBase = 0n
  let lotGross = 0n
  let unitBase = 0n
  let unitGross = 0n
  let computable = 0
  const documents = new Set<string>()
  const categories = new Map<string, NameCount>()
  const suppliers = new Map<string, NameCount>()
  const fileCategories = new Map<string, NameCount>()
  const fileSuppliers = new Map<string, NameCount>()
  const newCategories = new Set<string>()
  let supplierLinks = 0
  const buckets = new Map<string, { taxCode: string | null, label: string, rows: number, base: bigint, tax: bigint }>()
  const bump = (names: Map<string, NameCount>, name: string | null): void => {
    if (name === null) return
    const key = foldName(name)
    const entry = names.get(key) ?? { name, rows: 0 }

    entry.rows += 1
    names.set(key, entry)
  }

  for (const row of rows) {
    count.total += 1
    count[row.kind] += 1
    bump(fileCategories, row.category)
    bump(fileSuppliers, row.supplier)
    if (row.state === 'SKIPPED') { count.skipped += 1; continue }
    if (row.errorCount > 0) count.error += 1
    if (row.warningCount > 0) count.warning += 1
    if (row.state === 'NEEDS_DECISION') count.decision += 1
    bump(categories, row.unresolvedCategory)
    bump(suppliers, row.unresolvedSupplier)
    if (row.state !== 'READY' && row.state !== 'NEEDS_DECISION') continue

    if (row.action === 'CREATE') count.create += 1
    if (row.action === 'UPDATE') count.update += 1
    const entering = row.stockMode === 'OPENING' || row.stockMode === 'PURCHASE' ? row.unitsIn : 0

    unitsIn += entering
    if (row.stockMode === 'PURCHASE' && row.documentKey) documents.add(row.documentKey)
    if (row.createCategory && row.category !== null) newCategories.add(foldName(row.category))
    if (row.linkSupplier) supplierLinks += 1

    const profit = row.profit

    if (!profit || profit.status === 'UNKNOWN') count.unknown += 1
    if (!profit) continue
    if (profit.status === 'LOSS') count.loss += 1
    const units = BigInt(entering)

    // En una compra el total es exacto; el costo por unidad redondeado perdería centavos.
    if (row.stockMode === 'PURCHASE' && profit.investment !== null) investment += signedMinor(profit.investment)
    else if (profit.unitCost !== null) investment += signedMinor(profit.unitCost) * units
    if (profit.salePrice !== null) potentialSale += signedMinor(profit.salePrice) * units
    if (profit.saleBase !== null && profit.taxAmount !== null) {
      const key = profit.taxCode ?? ''
      const bucket = buckets.get(key) ?? { taxCode: profit.taxCode, label: profit.taxLabel ?? NO_TAX_LABEL, rows: 0, base: 0n, tax: 0n }

      bucket.rows += 1
      bucket.base += signedMinor(profit.saleBase) * units
      bucket.tax += signedMinor(profit.taxAmount) * units
      buckets.set(key, bucket)
    }
    if (profit.status !== 'UNKNOWN' && profit.grossProfitUnit !== null && profit.saleBase !== null) {
      const gross = signedMinor(profit.grossProfitUnit)
      const base = signedMinor(profit.saleBase)

      computable += 1
      potentialProfit = (potentialProfit ?? 0n) + gross * units
      lotBase += base * units
      lotGross += gross * units
      unitBase += base
      unitGross += gross
    }
  }

  const [gross, base] = lotBase > 0n ? [lotGross, lotBase] : [unitGross, unitBase]
  const order = (code: string | null): number => (code === null ? TAX_CODES.length : (TAX_CODES as readonly string[]).indexOf(code))

  return {
    totalRows: count.total,
    newRows: count.NEW,
    existingRows: count.EXISTING,
    duplicateRows: count.DUPLICATE_IN_FILE,
    ambiguousRows: count.AMBIGUOUS,
    errorRows: count.error,
    warningRows: count.warning,
    decisionRows: count.decision,
    skippedRows: count.skipped,
    toCreate: count.create,
    toUpdate: count.update,
    unitsIn,
    purchases: documents.size,
    unresolvedCategories: countNames(categories),
    unresolvedSuppliers: countNames(suppliers),
    investment: formatMinor(investment),
    potentialSale: formatMinor(potentialSale),
    potentialProfit: potentialProfit === null ? null : formatSignedMinor(potentialProfit),
    weightedMarginPercent: computable > 0 && base > 0n ? formatBasisPoints(divideHalfUp(gross * 10_000n, base)) : null,
    lossRows: count.loss,
    unknownProfitRows: count.unknown,
    taxDistribution: [...buckets.values()].sort((a, b) => order(a.taxCode) - order(b.taxCode))
      .map(bucket => ({ taxCode: bucket.taxCode, label: bucket.label, rows: bucket.rows, saleBase: formatMinor(bucket.base), taxAmount: formatMinor(bucket.tax) })),
    targetMarginPercent: targetMarginBps === null ? null : formatBasisPoints(targetMarginBps),
    fileCategories: countNames(fileCategories),
    fileSuppliers: countNames(fileSuppliers),
    categoriesToCreate: newCategories.size,
    supplierLinks
  }
}
