import {
 CategoryTaxInput, ProductTaxInput, resolveLineTax, TaxResolutionError
} from './resolve-line-tax'
import { buildTaxProfile, TaxProfile } from './tax-profile'

/** R10.03 (PRF-12): sin impuestos activos el producto no causa nada; código inválido o sin tasa → INVALID. */
export const IMPACT_NO_TAX = 'SIN_IMPUESTO'
export const IMPACT_INVALID = 'INVALID'

export interface TaxProfileChange {
  taxEnabled?: boolean | null
  taxDefaultCode?: string | null
  taxActivity?: string | null
  pricesIncludeTax?: boolean | null
}
export interface TaxCodeCount { code: string, count: number }
export interface TaxProfileImpact { total: number, changed: number, before: TaxCodeCount[], after: TaxCodeCount[] }

/** Perfil "después": mismas llaves de StoreSettings con el cambio encima (las ausentes no cambian). */
export const profileAfterChange = (settings: Record<string, unknown>, change: TaxProfileChange, current: TaxProfile): TaxProfile =>
  buildTaxProfile({ ...settings, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) },
    current.regime, current.primaryActivity, current.isFranchise, current.incResponsibleDeclared ?? null, current.vatResponsible ?? null, current.exemptProducer ?? null)

/** Código efectivo de la línea, igual que el cobro: sin código con impuestos activos → NO_GRAVADO. */
const effectiveCode = (product: ProductTaxInput, category: CategoryTaxInput | null, store: TaxProfile, at: Date): string => {
  if (!store.taxEnabled) return IMPACT_NO_TAX
  try {
    return (resolveLineTax({ product, category, store, at }) ?? resolveLineTax({ product: { ...product, taxCode: 'NO_GRAVADO' }, store, at }))?.code ?? IMPACT_NO_TAX
  } catch (error) {
    if (error instanceof TaxResolutionError) return IMPACT_INVALID
    throw error
  }
}
const counts = (codes: string[]): TaxCodeCount[] => {
  const map = new Map<string, number>()

  for (const code of codes) map.set(code, (map.get(code) ?? 0) + 1)

  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([code, count]) => ({ code, count }))
}

/** Pura: cuántos productos quedan en cada código antes y después del cambio (usa resolveLineTax). */
export function simulateTaxProfileImpact (input: {
  products: ReadonlyArray<ProductTaxInput & { carProId?: string | null }>
  categories: ReadonlyMap<string, CategoryTaxInput>
  before: TaxProfile
  after: TaxProfile
  at: Date
}): TaxProfileImpact {
  const before: string[] = []
  const after: string[] = []

  for (const product of input.products) {
    const category = product.carProId ? input.categories.get(product.carProId) ?? null : null

    before.push(effectiveCode(product, category, input.before, input.at))
    after.push(effectiveCode(product, category, input.after, input.at))
  }

  return { total: input.products.length, changed: before.filter((code, i) => code !== after[i]).length, before: counts(before), after: counts(after) }
}
