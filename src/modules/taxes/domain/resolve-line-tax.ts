import { activityFromCiiu } from './activity-from-ciiu'
import {
 getTaxCategory, isTaxCode, rateAt, TaxCode, TaxKind
} from './tax-catalog'
import {
 defaultTaxCodeFor, isVatResponsible, TaxProfile
} from './tax-profile'

export interface ProductTaxInput {
  taxCode?: string | null
  priceIncludesTax?: boolean | null
  /** Legacy: informativo, nunca se usa para cobrar. */
  vat?: number | string | null
}

/**
 * R5.01/R5.02 (MUL-1/MUL-5): datos fiscales de la categoría del producto. `activityCode` es el CIIU
 * de la actividad (`eaId`) asignada a la categoría (unidad de negocio); null = sin actividad propia.
 */
export interface CategoryTaxInput {
  taxCode?: string | null
  activityCode?: string | null
}

/**
 * D-13 (RT-03-04): nivel del que salió el código. UNCLASSIFIED = sin código en ningún nivel, vendido
 * como NO_GRAVADO por D-9 (se distingue del NO_GRAVADO legal en el reporte y el diagnóstico).
 */
export type TaxSource = 'PRODUCT' | 'CATEGORY' | 'ACTIVITY' | 'STORE' | 'UNCLASSIFIED'

export interface ResolvedLineTax {
  code: TaxCode
  kind: TaxKind
  /** Porcentaje (0 en PER_UNIT). */
  rate: number
  amountPerUnit?: number
  included: boolean
  deductible: boolean
  /** D-13: opcional para no romper dobles de prueba; resolveLineTax siempre lo llena. */
  source?: TaxSource
}

export class TaxResolutionError extends Error {
  constructor (message: string) {
    super(message)
    this.name = 'TaxResolutionError'
  }
}

/**
 * Impuesto aplicable a una línea. Pura: no lee BD ni reloj.
 * - `taxEnabled` false → null (nada cambia).
 * - Código efectivo (R5.01, 4 niveles): producto ?? categoría ?? default de la actividad de la
 *   categoría (CIIU división 56 → INC_8; otro → IVA según el régimen) ?? default de la tienda;
 *   sin ninguno → null (sin impuesto).
 * - No responsable de IVA (C1: declarado o derivado del régimen) → las categorías de familia IVA y el
 *   impuesto de bolsas (tributo DIAN 22, art. 512-15 ET: solo lo recauda el responsable de IVA) pasan a NO_GRAVADO.
 * - C3: tienda declarada no productora de bienes exentos → `IVA_EXENTO` pasa a `IVA_EXCLUIDO`.
 * - included = producto ?? tienda ?? true (Ley 1480 art. 26: el precio exhibido incluye impuestos).
 * Lanza TaxResolutionError si el código no existe en el catálogo o no tiene tasa vigente en `at`.
 */
/** '' o blancos = sin código (hereda el default), igual que el cliente. */
const blankToNull = (code: string | null | undefined): string | null =>
  typeof code === 'string' && code.trim() ? code.trim() : null
/** Default de la unidad de negocio: regla de la tienda aplicada al CIIU de la categoría. */
const activityDefault = (category: CategoryTaxInput | null | undefined, store: TaxProfile): TaxCode | null => {
  const activity = activityFromCiiu(category?.activityCode)
  const code = activity ? defaultTaxCodeFor(activity, store.regime, store.isFranchise, true, isVatResponsible(store)) : null

  // D-11 (RT-03-01): el default INC por actividad solo aplica a quien responde por INC; si no, hereda
  // el default de la tienda (p. ej. su NO_GRAVADO explícito).
  return code != null && getTaxCategory(code).family === 'INC' && store.incResponsible === false ? null : code
}
/** D-13: código efectivo y nivel del que salió (producto ?? categoría ?? actividad ?? tienda). */
const effectiveCode = (product: ProductTaxInput, category: CategoryTaxInput | null | undefined, store: TaxProfile): { raw: string, source: TaxSource } | null => {
  const levels: Array<[TaxSource, () => string | null]> = [
    ['PRODUCT', () => blankToNull(product.taxCode)],
    ['CATEGORY', () => blankToNull(category?.taxCode)],
    ['ACTIVITY', () => activityDefault(category, store)],
    ['STORE', () => blankToNull(store.defaultTaxCode)]
  ]

  for (const [source, read] of levels) {
    const raw = read()

    if (raw != null) return { raw, source }
  }

  return null
}
/** Tributos que solo recauda el responsable de IVA: toda la familia IVA y el impuesto de bolsas (DIAN 22). */
const BAG_DIAN_CODE = '22'
const collectedOnlyByVatResponsible = (code: TaxCode): boolean => {
  const category = getTaxCategory(code)

  return category.family === 'IVA' || category.dianCode === BAG_DIAN_CODE
}

export const resolveLineTax = ({ product, category, store, at }: {
  product: ProductTaxInput
  category?: CategoryTaxInput | null
  store: TaxProfile
  at: Date
}): ResolvedLineTax | null => {
  if (!store.taxEnabled) return null
  const effective = effectiveCode(product, category, store)

  if (effective == null) return null
  const rawCode = effective.raw

  if (!isTaxCode(rawCode)) throw new TaxResolutionError(`Categoría de impuesto desconocida: ${String(rawCode)}`)

  let code: TaxCode = rawCode

  if (!isVatResponsible(store) && collectedOnlyByVatResponsible(code)) code = 'NO_GRAVADO'
  // C3: quien se declaró no productor de bienes exentos los vende como excluidos (arts. 439 y 477 ET).
  else if (code === 'IVA_EXENTO' && store.exemptProducer === false) code = 'IVA_EXCLUIDO'

  const taxCategory = getTaxCategory(code)
  const version = rateAt(code, at)

  if (!version) throw new TaxResolutionError(`Sin tasa vigente para ${code} en ${at.toISOString()}`)

  const included = product.priceIncludesTax ?? store.pricesIncludeTax ?? true

  return taxCategory.kind === 'PER_UNIT'
    ? { code, kind: 'PER_UNIT', rate: 0, amountPerUnit: version.amountPerUnit ?? 0, included, deductible: taxCategory.deductible, source: effective.source }
    : { code, kind: 'PERCENT', rate: version.rate ?? 0, included, deductible: taxCategory.deductible, source: effective.source }
}

export type TaxWarning = 'LEGACY_VAT_IGNORED'

/**
 * Aviso para la UI: el producto solo tiene el `vat` legacy (19/5), sin categoría
 * ni default de tienda, así que no se le cobrará impuesto.
 */
export const legacyVatWarning = (product: ProductTaxInput, store: TaxProfile, category?: CategoryTaxInput | null): TaxWarning | null => {
  if (!store.taxEnabled || effectiveCode(product, category, store) != null) return null
  const vat = Number(product.vat)

  return vat === 19 || vat === 5 ? 'LEGACY_VAT_IGNORED' : null
}
