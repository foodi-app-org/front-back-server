/**
 * Formato exacto de montos y cantidades para todo texto que ve el cliente o el
 * comercio (ticket impreso, comprobante y avisos por WhatsApp): una sola regla,
 * el mismo importe se lee igual en papel y en el chat.
 */

/** Número finito o `fallback`; acepta strings con separadores de miles ("1,234.5"). */
export const toFiniteNumber = (value: unknown, fallback = 0): number => {
  const n = typeof value === 'string' ? Number(value.replace(/[, ]+/g, '')) : Number(value)

  return Number.isFinite(n) ? n : fallback
}

export const CURRENCY_LOCALES: Record<string, string> = { COP: 'es-CO', USD: 'en-US', MXN: 'es-MX', PEN: 'es-PE', EUR: 'es-ES' }
/** Monedas que se muestran sin centavos salvo que el monto los tenga. */
const ZERO_DECIMALS = new Set(['COP'])
const NUMERIC_PARTS = new Set(['integer', 'group', 'decimal', 'fraction'])

export interface MoneyFormat {
  /** ISO de la moneda del comercio; COP por defecto. */
  currency?: string
  /** Separadores elegidos por el dueño (es-CO: 1.234,50; en-US: 1,234.50). */
  numberLocale?: string
}

/** El POS solo trabaja en pesos colombianos: una moneda distinta guardada antes se lee como COP. */
export const STORE_CURRENCY = 'COP'

export const normalizeCurrency = (currency?: string | null): string =>
  currency && /^[A-Z]{3}$/.test(currency) ? currency : 'COP'

/**
 * "$20.000" (COP entero) / "$20.000,50" (COP con centavos) / "$1,234.50" (USD).
 * Redondea a centavos: nunca pierde los decimales que el monto tiene.
 * @param showCents Fuerza dos decimales aunque el monto sea entero.
 */
export const formatMoneyAmount = (amount: unknown, format: MoneyFormat = {}, showCents = false): string => {
  const currency = normalizeCurrency(format.currency)
  const numberLocale = format.numberLocale ?? CURRENCY_LOCALES[currency] ?? 'es-CO'
  const value = Math.round(toFiniteNumber(amount) * 100) / 100
  const decimals = !showCents && ZERO_DECIMALS.has(currency) && Number.isInteger(value) ? 0 : 2

  try {
    const currencyLocale = CURRENCY_LOCALES[currency] ?? 'es-CO'
    const parts = new Intl.NumberFormat(currencyLocale, {
      style: 'currency', currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals, currencyDisplay: 'narrowSymbol'
    }).formatToParts(value)
    const first = parts.findIndex(part => part.type === 'integer')
    let end = first

    while (end < parts.length && NUMERIC_PARTS.has(parts[end].type)) end++
    const digits = new Intl.NumberFormat(numberLocale, {
      minimumFractionDigits: decimals, maximumFractionDigits: decimals
    }).format(Math.abs(value))

    return [...parts.slice(0, first).map(part => part.value), digits, ...parts.slice(end).map(part => part.value)].join('').replace(/\s/g, '')
  } catch {
    return value.toFixed(decimals)
  }
}

/** Cantidades con hasta dos decimales (productos por peso). */
export const formatDecimalQuantity = (value: unknown, numberLocale = 'es-CO'): string =>
  new Intl.NumberFormat(numberLocale, { maximumFractionDigits: 2 }).format(toFiniteNumber(value))
