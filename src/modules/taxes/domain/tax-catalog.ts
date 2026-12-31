/**
 * Catálogo fiscal (Colombia) en código: categorías, no tasas sueltas.
 *
 * Cada tasa tiene vigencia [validFrom, validTo] en fecha civil de Colombia
 * (America/Bogota, UTC−5 fijo, sin horario de verano). Una tasa nueva se agrega
 * cerrando la anterior (validTo) y abriendo otra: nunca se edita una vigente,
 * porque las ventas emitidas guardan su propio snapshot.
 */

export const TAX_CODES = [
  'IVA_19',
  'IVA_5',
  'IVA_EXENTO',
  'IVA_EXCLUIDO',
  'INC_8',
  'NO_GRAVADO',
  'INC_BOLSA'
] as const
export type TaxCode = (typeof TAX_CODES)[number]

export type TaxFamily = 'IVA' | 'INC' | 'NONE'
export type TaxKind = 'PERCENT' | 'PER_UNIT'

export interface TaxRateVersion {
  /** Porcentaje (PERCENT). */
  rate?: number
  /** Valor fijo por unidad en COP (PER_UNIT). */
  amountPerUnit?: number
  /** Fecha civil inclusiva YYYY-MM-DD. */
  validFrom: string
  /** Fecha civil inclusiva YYYY-MM-DD; null = vigente sin fin. */
  validTo: string | null
  /**
   * C6: última fecha civil (inclusiva) para la que la autoridad certificó esta tarifa (p. ej. la de bolsas,
   * que la DIAN reajusta cada año). Pasada esa fecha la tarifa se sigue aplicando (no se bloquea la venta),
   * pero el catálogo debe actualizarse: `taxRateAlert` lo avisa. Ausente = tarifa sin reajuste periódico.
   */
  certifiedThrough?: string | null
}

export interface TaxCategory {
  code: TaxCode
  label: string
  family: TaxFamily
  kind: TaxKind
  /** Código de tributo DIAN: '01' IVA, '04' INC, '22' bolsa; null si no causa. */
  dianCode: '01' | '04' | '22' | null
  /** Si el impuesto es descontable para el comprador responsable. */
  deductible: boolean
  rates: readonly TaxRateVersion[]
}

const SINCE_ALWAYS = '2000-01-01'

export const TAX_CATALOG: Readonly<Record<TaxCode, TaxCategory>> = {
  IVA_19: {
    code: 'IVA_19', label: 'IVA 19%', family: 'IVA', kind: 'PERCENT', dianCode: '01', deductible: true,
    rates: [{ rate: 19, validFrom: '2017-01-01', validTo: null }]
  },
  IVA_5: {
    // La reforma en trámite eliminaría el 5% en 2028: se cerrará con validTo cuando sea ley.
    code: 'IVA_5', label: 'IVA 5%', family: 'IVA', kind: 'PERCENT', dianCode: '01', deductible: true,
    rates: [{ rate: 5, validFrom: '2017-01-01', validTo: null }]
  },
  IVA_EXENTO: {
    code: 'IVA_EXENTO', label: 'IVA exento (0%)', family: 'IVA', kind: 'PERCENT', dianCode: '01', deductible: true,
    rates: [{ rate: 0, validFrom: SINCE_ALWAYS, validTo: null }]
  },
  IVA_EXCLUIDO: {
    code: 'IVA_EXCLUIDO', label: 'Excluido de IVA', family: 'IVA', kind: 'PERCENT', dianCode: null, deductible: false,
    rates: [{ rate: 0, validFrom: SINCE_ALWAYS, validTo: null }]
  },
  INC_8: {
    code: 'INC_8', label: 'Impuesto al consumo 8%', family: 'INC', kind: 'PERCENT', dianCode: '04', deductible: false,
    rates: [{ rate: 8, validFrom: '2013-01-01', validTo: null }]
  },
  NO_GRAVADO: {
    code: 'NO_GRAVADO', label: 'No gravado', family: 'NONE', kind: 'PERCENT', dianCode: null, deductible: false,
    rates: [{ rate: 0, validFrom: SINCE_ALWAYS, validTo: null }]
  },
  INC_BOLSA: {
    code: 'INC_BOLSA', label: 'Impuesto a la bolsa plástica', family: 'INC', kind: 'PER_UNIT', dianCode: '22', deductible: false,
    // Tarifa 2026: Circular DIAN 000005 del 16-12-2025. Se reajusta cada año con el IPC (art. 512-15 ET).
    // Al publicarse la siguiente: cerrar esta versión con `validTo: '<año>-12-31'` y agregar la nueva con
    // `validFrom: '<año+1>-01-01'` y su `certifiedThrough`.
    rates: [{ amountPerUnit: 73, validFrom: '2026-01-01', validTo: null, certifiedThrough: '2026-12-31' }]
  }
}

export const isTaxCode = (value: unknown): value is TaxCode =>
  typeof value === 'string' && (TAX_CODES as readonly string[]).includes(value)

export const getTaxCategory = (code: TaxCode): TaxCategory => TAX_CATALOG[code]

const BOGOTA_OFFSET_MS = 5 * 60 * 60 * 1000

/** Fecha civil de Colombia (YYYY-MM-DD) del instante `at`. */
export const colombiaCivilDate = (at: Date): string =>
  new Date(at.getTime() - BOGOTA_OFFSET_MS).toISOString().slice(0, 10)

/** Tasa vigente de la categoría en la fecha dada; null si no hay ninguna vigente. */
export const rateAt = (code: TaxCode, at: Date): TaxRateVersion | null => {
  const category = TAX_CATALOG[code]

  if (!category || Number.isNaN(at.getTime())) return null
  const day = colombiaCivilDate(at)

  return category.rates.find(r => r.validFrom <= day && (r.validTo === null || day <= r.validTo)) ?? null
}

/**
 * C6 (R4.10): estado de la tarifa de una categoría frente al calendario.
 * - EXPIRED: no hay tarifa vigente (las ventas con este código se rechazan).
 * - EXPIRING: la vigente termina dentro de la ventana y no hay otra cargada que la continúe.
 * - STALE: la certificación de la vigente ya venció; se sigue cobrando la tarifa anterior.
 * - RENEWAL_DUE: la certificación vence dentro de la ventana.
 */
export type TaxRateAlertKind = 'EXPIRED' | 'EXPIRING' | 'STALE' | 'RENEWAL_DUE'
export interface TaxRateAlert {
  code: TaxCode
  kind: TaxRateAlertKind
  /** Fecha civil YYYY-MM-DD del hecho (fin de vigencia o de certificación); null si nunca hubo tarifa. */
  until: string | null
}

/** Días de anticipación con que se avisa una tarifa por vencer o por renovar. */
export const TAX_RATE_ALERT_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000
/** Día civil siguiente a una fecha YYYY-MM-DD. */
const nextCivilDay = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10)

/** Pura: aviso de la categoría en `at`, o null si su tarifa no requiere atención. */
export const taxRateAlert = (code: TaxCode, at: Date, days: number = TAX_RATE_ALERT_DAYS): TaxRateAlert | null => {
  const category = TAX_CATALOG[code]

  if (!category || Number.isNaN(at.getTime())) return null
  const day = colombiaCivilDate(at)
  const limit = colombiaCivilDate(new Date(at.getTime() + days * DAY_MS))
  const current = rateAt(code, at)

  if (!current) {
    const ended = category.rates.map(rate => rate.validTo).filter((date): date is string => date != null && date < day).sort().pop() ?? null

    return { code, kind: 'EXPIRED', until: ended }
  }
  // Solo continúa la tarifa la versión posterior que empieza a más tardar el día siguiente al fin de la vigente
  // (o de su certificación, si no tiene fin): con un hueco entre ambas `rateAt` daría null y sí hay que avisar.
  const coveredUntil = current.validTo ?? current.certifiedThrough ?? null
  const hasSuccessor = coveredUntil != null &&
    category.rates.some(rate => rate.validFrom > current.validFrom && rate.validFrom <= nextCivilDay(coveredUntil))

  if (hasSuccessor) return null
  if (current.validTo != null && current.validTo <= limit) return { code, kind: 'EXPIRING', until: current.validTo }
  if (current.certifiedThrough != null) {
    if (current.certifiedThrough < day) return { code, kind: 'STALE', until: current.certifiedThrough }
    if (current.certifiedThrough <= limit) return { code, kind: 'RENEWAL_DUE', until: current.certifiedThrough }
  }

  return null
}

/** Avisos de todo el catálogo en `at`, en el orden de `TAX_CODES`. */
export const taxRateAlerts = (at: Date, days: number = TAX_RATE_ALERT_DAYS): TaxRateAlert[] =>
  TAX_CODES.map(code => taxRateAlert(code, at, days)).filter((alert): alert is TaxRateAlert => alert != null)
