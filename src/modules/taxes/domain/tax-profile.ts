import { TaxRegime } from '@modules/merchant_legal/domain/entities/store-legal-profile.entity'

import { activityFromCiiu } from './activity-from-ciiu'
import { isTaxCode, TaxCode } from './tax-catalog'

export const TAX_ACTIVITIES = ['RESTAURANT_INC', 'RETAIL_IVA'] as const
export type TaxActivity = (typeof TAX_ACTIVITIES)[number]

/** Origen de la actividad efectiva: StoreSettings explícito, CIIU principal del comercio, o ninguno. */
export type TaxActivitySource = 'CONFIG' | 'MERCHANT'

/** Actividad económica CIIU principal del perfil legal (store_economic_activities.isPrimary). */
export interface PrimaryEconomicActivity {
  code: string
  name: string
}

/** Perfil fiscal de la tienda: configuración (StoreSettings) + régimen del perfil legal. */
export interface TaxProfile {
  /** false (default) → el motor no aplica impuestos: comportamiento actual. */
  taxEnabled: boolean
  /** Valor GUARDADO de `taxEnabled`: null = nadie lo ha definido (no equivale a «no»). Ausente = no se sabe. */
  taxEnabledDeclared?: boolean | null
  /** El comercio ya registró ventas; solo se lee cuando falta definir los impuestos. */
  hasSales?: boolean
  /** Actividad efectiva: `taxActivity` configurado o, si es null, derivada del CIIU principal. */
  activity: TaxActivity | null
  activitySource: TaxActivitySource | null
  primaryActivity: PrimaryEconomicActivity | null
  /** null cuando la tienda no tiene perfil legal registrado. */
  regime: TaxRegime | null
  /** R4.06: restaurante de franquicia (perfil legal vigente). Con RESTAURANT_INC el default es IVA_19. */
  isFranchise?: boolean
  /**
   * D-11 (RT-03-01): responsable de INC efectivo. El default CIIU 56 → INC_8 (de la tienda o de la
   * categoría) solo aplica si es true. Ausente = true (compatibilidad con perfiles armados sin él).
   */
  incResponsible?: boolean
  /**
   * Valor DECLARADO en el perfil legal (null = sin declarar). `incResponsible` es el efectivo, ya derivado;
   * la simulación de cambios (`profileAfterChange`) reutiliza este para derivar igual que el cobro.
   */
  incResponsibleDeclared?: boolean | null
  /**
   * C1: responsable de IVA efectivo. Declarado en el perfil legal o, sin declarar, derivado del régimen
   * (solo NO_RESPONSABLE_IVA → false). Un contribuyente del SIMPLE que solo desarrolla actividades del
   * numeral 1 del art. 908 ET no es responsable (art. 437 par. 4): lo declara con false.
   * Ausente = derivado del régimen (compatibilidad con perfiles armados sin él).
   */
  vatResponsible?: boolean
  /**
   * C3: productor de bienes exentos (art. 477 ET). Solo el productor es responsable con derecho a devolución;
   * el comercializador no lo es por esas ventas (art. 439). false = minorista: un producto `IVA_EXENTO` se vende
   * como `IVA_EXCLUIDO`. null/ausente = sin declarar: se conserva el comportamiento previo (se permite exento).
   */
  exemptProducer?: boolean | null
  /** Categoría que hereda el producto sin `taxCode`; null = sin impuesto. */
  defaultTaxCode: TaxCode | null
  pricesIncludeTax: boolean | null
  /** El domicilio es base del INC (Oficio DIAN 904106/2022); configurable. */
  deliveryTaxable: boolean
}

/** C1: sin declaración, solo el régimen NO_RESPONSABLE_IVA deja de responder por IVA (comportamiento previo). */
export const vatResponsibleFromRegime = (regime: TaxRegime | null | undefined): boolean => regime !== TaxRegime.NO_RESPONSABLE_IVA

/** C1: responsable de IVA efectivo de un perfil (declarado ?? derivado del régimen). */
export const isVatResponsible = (profile: Pick<TaxProfile, 'regime' | 'vatResponsible'>): boolean =>
  typeof profile.vatResponsible === 'boolean' ? profile.vatResponsible : vatResponsibleFromRegime(profile.regime)

/**
 * El perfil legal declarado obliga a decidir si se cobran impuestos: responde por IVA o declaró responder por INC.
 * El INC derivado (sin declarar) no cuenta: su valor por defecto es «sí» para cualquier comercio.
 */
export const requiresTaxDecision = (profile: Pick<TaxProfile, 'regime' | 'vatResponsible' | 'incResponsibleDeclared'>): boolean =>
  profile.regime !== null && (isVatResponsible(profile) || profile.incResponsibleDeclared === true)

/** H-04: responsable de IVA o INC que nunca definió `taxEnabled`. Un valor guardado, aunque sea «no», se respeta. */
export const isTaxDecisionPending = (profile: Pick<TaxProfile, 'regime' | 'vatResponsible' | 'incResponsibleDeclared' | 'taxEnabledDeclared'>): boolean =>
  profile.taxEnabledDeclared === null && requiresTaxDecision(profile)

/**
 * Impide cobrar solo antes de la primera venta. A quien ya vende (p. ej. actualiza desde una versión sin esta regla) se
 * le advierte: no se le detiene la caja. Sin saber si hay ventas se exige.
 */
export const blocksSaleByTaxDecision = (profile: Parameters<typeof isTaxDecisionPending>[0] & Pick<TaxProfile, 'hasSales'>): boolean =>
  isTaxDecisionPending(profile) && profile.hasSales !== true

export const TAX_DECISION_REQUIRED = 'TAX_DECISION_REQUIRED'
export const TAX_DECISION_REQUIRED_MESSAGE = 'No se registró la venta: el comercio figura como responsable de IVA o de INC y aún no ha definido si cobra impuestos. El propietario debe definirlo en Configuración > General > Impuestos.'

/**
 * Categoría por defecto según actividad, régimen y franquicia.
 * Quien no responde por IVA no lo cobra, sea cual sea la actividad.
 */
export const defaultTaxCodeFor = (
  activity: TaxActivity | null,
  regime: TaxRegime | null,
  isFranchise = false,
  incResponsible = true,
  vatResponsible: boolean = vatResponsibleFromRegime(regime)
): TaxCode | null => {
  // R4.06 (ONB-8): el restaurante que opera como franquicia causa IVA y no INC (art. 426 par. E.T.);
  // si no es responsable de IVA no lo cobra.
  if (activity === 'RESTAURANT_INC' && isFranchise) return vatResponsible ? 'IVA_19' : 'NO_GRAVADO'
  // La no responsabilidad es de IVA, no de INC (art. 512-13 ET: las personas jurídicas siempre responden
  // por INC). Un restaurante no responsable de IVA sigue con INC 8%; quien tampoco responda por INC lo
  // configura explícitamente con NO_GRAVADO.
  // D-11 (RT-03-01): el restaurante que no responde por INC no lo cobra.
  if (activity === 'RESTAURANT_INC') return incResponsible ? 'INC_8' : 'NO_GRAVADO'
  if (!vatResponsible) return 'NO_GRAVADO'
  if (activity === 'RETAIL_IVA') return 'IVA_19'

  return null
}

/**
 * Actividad efectiva = `taxActivity` configurado explícitamente; si es null se deriva del CIIU
 * principal del perfil legal (activityFromCiiu); sin ninguno → null.
 */
export const effectiveTaxActivity = (
  configured: unknown,
  primaryCiiu: string | null | undefined
): { activity: TaxActivity | null, source: TaxActivitySource | null } => {
  if ((TAX_ACTIVITIES as readonly unknown[]).includes(configured)) return { activity: configured as TaxActivity, source: 'CONFIG' }
  const derived = activityFromCiiu(primaryCiiu)

  return derived ? { activity: derived, source: 'MERCHANT' } : { activity: null, source: null }
}

const asBool = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null)
const isRegime = (value: unknown): value is TaxRegime =>
  typeof value === 'string' && (Object.values(TaxRegime) as string[]).includes(value)

/**
 * Pura: arma el perfil desde las llaves de StoreSettings, el régimen legal y el CIIU principal.
 * Valores inválidos o ausentes caen al default seguro (taxEnabled=false).
 */
export const buildTaxProfile = (
  settings: Record<string, unknown>,
  regime: unknown,
  primaryActivity: PrimaryEconomicActivity | null = null,
  isFranchise: unknown = false,
  incResponsible: unknown = null,
  vatResponsible: unknown = null,
  exemptProducer: unknown = null
): TaxProfile => {
  const { activity, source } = effectiveTaxActivity(settings.taxActivity, primaryActivity?.code)
  const safeRegime = isRegime(regime) ? regime : null
  const franchise = isFranchise === true
  // D-11: declarado en el perfil legal; null (legacy) → false solo con NO_GRAVADO explícito de la tienda.
  const incResp = asBool(incResponsible) ?? settings.taxDefaultCode !== 'NO_GRAVADO'
  // C1: declarado en el perfil legal; null (sin declarar) → derivado del régimen, como antes.
  const vatResp = asBool(vatResponsible) ?? vatResponsibleFromRegime(safeRegime)

  return {
    taxEnabled: asBool(settings.taxEnabled) ?? false,
    taxEnabledDeclared: asBool(settings.taxEnabled),
    activity,
    activitySource: source,
    primaryActivity,
    regime: safeRegime,
    isFranchise: franchise,
    incResponsible: incResp,
    incResponsibleDeclared: asBool(incResponsible),
    vatResponsible: vatResp,
    exemptProducer: asBool(exemptProducer),
    defaultTaxCode: isTaxCode(settings.taxDefaultCode) ? settings.taxDefaultCode : defaultTaxCodeFor(activity, safeRegime, franchise, incResp, vatResp),
    pricesIncludeTax: asBool(settings.pricesIncludeTax),
    deliveryTaxable: asBool(settings.deliveryTaxable) ?? true
  }
}
