import { requirePermission } from '@shared/infrastructure/authorization/authorize'
import { GraphQLContext } from '@shared/types/context'
import { LogDanger, LogWarning } from '@shared/utils/logger.utils'

import {
 activityFromCiiu, defaultItemType, isItemType, ItemType
} from '../../../domain/activity-from-ciiu'
import {
 CategoryTaxInput, legacyVatWarning, ResolvedLineTax,resolveLineTax
} from '../../../domain/resolve-line-tax'
import {
 getTaxCategory, rateAt, TAX_CODES, taxRateAlert
} from '../../../domain/tax-catalog'
import { computeTaxPreview } from '../../../domain/tax-preview'
import {
 blocksSaleByTaxDecision, isTaxDecisionPending, requiresTaxDecision, TaxProfile
} from '../../../domain/tax-profile'
import { TaxProfileChange } from '../../../domain/tax-profile-impact'
import { loadCategoryTaxes } from '../../../infrastructure/load-category-taxes'
import { loadTaxProfile } from '../../../infrastructure/load-tax-profile'
import { loadTaxProfileImpact } from '../../../infrastructure/load-tax-profile-impact'
import { withSalesHistory } from '../../../infrastructure/sales-history'
import { loadTaxReport } from '../../../infrastructure/tax-report.query'

interface ProductParent {
  pId?: string | null
  ProPrice?: number | string | null
  taxCode?: string | null
  priceIncludesTax?: boolean | null
  vat?: number | string | null
  carProId?: string | null
  itemType?: string | null
}

/** Un perfil por request: evita N+1 al resolver taxPreview en listados. */
const profilesByRequest = new WeakMap<object, Map<string, Promise<TaxProfile>>>()
const profileFor = (context: GraphQLContext, storeId: string): Promise<TaxProfile> => {
  let byStore = profilesByRequest.get(context)

  if (!byStore) {
    byStore = new Map()
    profilesByRequest.set(context, byStore)
  }
  let pending = byStore.get(storeId)

  if (!pending) {
    pending = loadTaxProfile(storeId)
    byStore.set(storeId, pending)
    // No memorizar fallos: el siguiente campo reintenta.
    pending.catch(() => byStore?.delete(storeId))
  }

  return pending
}
/** R5.01: categorías con dato fiscal, una vez por request y tienda (sin N+1 en listados). */
const categoriesByRequest = new WeakMap<object, Map<string, Promise<Map<string, CategoryTaxInput>>>>()
const categoryTaxesFor = (context: GraphQLContext, storeId: string): Promise<Map<string, CategoryTaxInput>> => {
  let byStore = categoriesByRequest.get(context)

  if (!byStore) {
    byStore = new Map()
    categoriesByRequest.set(context, byStore)
  }
  let pending = byStore.get(storeId)

  if (!pending) {
    pending = loadCategoryTaxes(storeId)
    byStore.set(storeId, pending)
    pending.catch(() => byStore?.delete(storeId))
  }

  return pending
}

export const taxCategoriesAt = (at: Date) => TAX_CODES.map(code => {
  const category = getTaxCategory(code)
  const version = rateAt(code, at)
  // C6 (R4.10): tarifa por vencer, vencida o con la certificación anual por renovar.
  const alert = taxRateAlert(code, at)

  return {
    code,
    label: category.label,
    family: category.family,
    kind: category.kind,
    dianCode: category.dianCode,
    deductible: category.deductible,
    rate: category.kind === 'PERCENT' ? (version?.rate ?? null) : null,
    amountPerUnit: category.kind === 'PER_UNIT' ? (version?.amountPerUnit ?? null) : null,
    alert: alert?.kind ?? null,
    alertUntil: alert?.until ?? null
  }
})

/**
 * Vista previa del ProPrice; null si la tienda no tiene impuestos activos.
 * Sin código en ningún nivel → NO_GRAVADO, igual que el cobro (register-sale R5.09): el POS usa
 * `code`/`included` como impuesto efectivo de la línea.
 */
export const buildProductTaxPreview = (product: ProductParent, store: TaxProfile, at: Date, category: CategoryTaxInput | null = null) => {
  const price = Number(product.ProPrice ?? 0)

  if (!store.taxEnabled || !Number.isFinite(price)) return null
  const warning = legacyVatWarning(product, store, category)
  const classified = resolveLineTax({ product, category, store, at })
  // D-13 (RT-03-04): el NO_GRAVADO por falta de clasificación sale marcado UNCLASSIFIED (aviso en el POS).
  const unclassified = classified ? null : resolveLineTax({ product: { ...product, taxCode: 'NO_GRAVADO' }, store, at })
  const tax: ResolvedLineTax | null = classified ?? (unclassified ? { ...unclassified, source: 'UNCLASSIFIED' } : null)

  if (!tax) return null
  const { base, tax: amount } = computeTaxPreview(price, tax)

  return {
    code: tax.code,
    label: getTaxCategory(tax.code).label,
    rate: tax.rate,
    amountPerUnit: tax.amountPerUnit ?? null,
    included: tax.included,
    base,
    tax: amount,
    warning,
    source: tax.source ?? null
  }
}

export const taxesResolvers = {
  Query: {
    taxCategories: () => taxCategoriesAt(new Date()),
    /** TAX-2.7: la política (finance.read) ya se validó; se re-verifica aquí para no depender del orden. */
    taxReport: async (_: unknown, { from, to }: { from: Date | string, to: Date | string }, context: GraphQLContext) => {
      const access = requirePermission(context, 'finance', 'read')

      return await loadTaxReport(access.idStore, new Date(from), new Date(to))
    },
    /** R10.03: política settings.read; se re-verifica aquí. Solo lectura. */
    taxProfileImpact: async (_: unknown, { change }: { change: TaxProfileChange }, context: GraphQLContext) => {
      const access = requirePermission(context, 'settings', 'read')

      return await loadTaxProfileImpact(access.idStore, change)
    },
    storeTaxProfile: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const storeId = context.restaurant

      if (!storeId) return null

      return await profileFor(context, storeId)
    }
  },
  StoreTaxProfile: {
    taxDefined: (profile: TaxProfile) => typeof profile.taxEnabledDeclared === 'boolean',
    taxDecisionRequired: (profile: TaxProfile) => requiresTaxDecision(profile),
    taxDecisionPending: (profile: TaxProfile) => isTaxDecisionPending(profile),
    taxDecisionBlocksSales: async (profile: TaxProfile, _: unknown, context: GraphQLContext) =>
      blocksSaleByTaxDecision(context.restaurant ? await withSalesHistory(context.restaurant, profile) : profile),
    primaryActivityCode: (profile: TaxProfile) => profile.primaryActivity?.code ?? null,
    primaryActivityName: (profile: TaxProfile) => profile.primaryActivity?.name ?? null,
    regimeSource: (profile: TaxProfile) => (profile.regime ? 'MERCHANT' : null)
  },
  ProductFood: {
    /** R5.07: valor guardado; si no hay, default por la actividad de la categoría ?? la de la tienda. */
    itemType: async (parent: ProductParent & { idStore?: string | null }, _: unknown, context: GraphQLContext): Promise<ItemType | null> => {
      if (isItemType(parent.itemType)) return parent.itemType
      const storeId = context.restaurant ?? parent.idStore

      if (!storeId) return null
      try {
        const category = parent.carProId ? (await categoryTaxesFor(context, storeId)).get(parent.carProId) ?? null : null

        return defaultItemType(activityFromCiiu(category?.activityCode) ?? (await profileFor(context, storeId)).activity)
      } catch (error) {
        LogWarning(`[taxes] itemType default unavailable store=${storeId} pId=${String(parent.pId ?? '')}: ${error instanceof Error ? error.message : String(error)}`)

        return null
      }
    },
    taxPreview: async (parent: ProductParent & { idStore?: string | null }, _: unknown, context: GraphQLContext) => {
      const storeId = context.restaurant ?? parent.idStore

      if (!storeId) return null
      try {
        const store = await profileFor(context, storeId)

        if (!store.taxEnabled) return null
        const category = parent.carProId ? (await categoryTaxesFor(context, storeId)).get(parent.carProId) ?? null : null

        return buildProductTaxPreview(parent, store, new Date(), category)
      } catch (error) {
        // Último recurso: un dato fiscal inválido no rompe el listado, pero queda registrado (el cobro
        // de ese producto lo rechaza el back con el mismo error).
        LogDanger(`[taxes] taxPreview unavailable store=${storeId} pId=${String(parent.pId ?? '')}: ${error instanceof Error ? error.message : String(error)}`)

        return null
      }
    }
  }
}
