import { formatMinor, minor } from 'exact-cart-totals'

import { MONEY_MAX_MINOR } from './product-import'

/**
 * Lectura de montos escritos a mano en una hoja de cálculo. Nunca usa `Number`: el resultado es un decimal
 * canónico con dos decimales ("1250.50") o un rechazo. Ante la duda, error: no se adivina un precio.
 *
 * REGLA
 * 1. Se quitan espacios y el símbolo de moneda (`$`, `COP`). Signos, letras o notación científica → inválido.
 * 2. Con punto Y coma, el separador que aparece de último es el decimal y el otro es de miles
 *    ("1.250,50" y "1,250.50" → 1250.50). Los grupos de miles deben ser de 3 dígitos exactos.
 * 3. Con un solo tipo de separador:
 *    a. repetido ("1.250.000") → miles;
 *    b. una vez, seguido de 1 o 2 dígitos ("1250.5", "12,50") → decimal;
 *    c. una vez, seguido de exactamente 3 dígitos ("1.250", "1,250") → miles, porque un monto admite máximo dos
 *       decimales y por tanto no puede ser decimal... SALVO que el archivo use ese mismo carácter como decimal
 *       en otra celda (convención detectada con `detectDecimalConvention`): entonces es ambiguo y se rechaza.
 *       Es decir, "1.250" es mil doscientos cincuenta si el archivo usa coma decimal o no hay otra señal; si el
 *       archivo usa punto decimal ("1250.5" en otra fila), se rechaza.
 *    d. cualquier otra forma ("1250.", "1.2500", "0.500", "1250.500") → inválido.
 * 4. Máximo dos decimales, no negativo y dentro del tope del precio de producto.
 */
export type DecimalConvention = '.' | ',' | 'MIXED' | null

export type MoneyParse =
  | { ok: true, value: string }
  | { ok: false, reason: 'EMPTY' | 'INVALID' | 'AMBIGUOUS' }

const invalid: MoneyParse = { ok: false, reason: 'INVALID' }
const clean = (raw: string | null | undefined): string =>
  String(raw ?? '').replace(/[\s  ]/g, '').replace(/^(?:COP|\$)+/i, '').replace(/(?:COP|\$)+$/i, '')
const validThousands = (text: string, separator: string): boolean => {
  const groups = text.split(separator)

  return /^[1-9]\d{0,2}$/.test(groups[0]) && groups.slice(1).every(group => /^\d{3}$/.test(group))
}

interface Shape {
  /** Dígitos de la parte entera, sin separadores. */
  whole: string
  decimals: string
  /** Carácter que la celda usa sin duda como decimal. */
  decimalSign: '.' | ',' | null
  /** Carácter cuyo papel (miles) depende de la convención del archivo. */
  doubtful: '.' | ',' | null
}

const shapeOf = (text: string): Shape | null => {
  if (!/^[\d.,]+$/.test(text) || !/\d/.test(text)) return null
  const dots = text.split('.').length - 1
  const commas = text.split(',').length - 1

  if (dots === 0 && commas === 0) return { whole: text, decimals: '', decimalSign: null, doubtful: null }
  if (dots > 0 && commas > 0) {
    const decimalSign = text.lastIndexOf('.') > text.lastIndexOf(',') ? '.' : ','
    const thousands = decimalSign === '.' ? ',' : '.'

    if (text.split(decimalSign).length !== 2) return null
    const [whole, decimals] = text.split(decimalSign)

    if (!/^\d{1,2}$/.test(decimals) || !validThousands(whole, thousands)) return null

    return { whole: whole.split(thousands).join(''), decimals, decimalSign, doubtful: null }
  }
  const sign = dots > 0 ? '.' : ','

  if (Math.max(dots, commas) > 1) {
    return validThousands(text, sign) ? { whole: text.split(sign).join(''), decimals: '', decimalSign: null, doubtful: null } : null
  }
  const [whole, tail] = text.split(sign)

  if (/^\d+$/.test(whole) && /^\d{1,2}$/.test(tail)) return { whole, decimals: tail, decimalSign: sign, doubtful: null }
  if (/^\d{3}$/.test(tail) && validThousands(text, sign)) return { whole: whole + tail, decimals: '', decimalSign: null, doubtful: sign }

  return null
}

/** Convención decimal del archivo: la que usan sus celdas no ambiguas. MIXED = el archivo mezcla ambas. */
export function detectDecimalConvention (values: Iterable<string | null | undefined>): DecimalConvention {
  let seen: DecimalConvention = null

  for (const value of values) {
    const sign = shapeOf(clean(value))?.decimalSign

    if (!sign) continue
    if (seen === null) seen = sign
    else if (seen !== sign) return 'MIXED'
  }

  return seen
}

export function parseMoney (raw: string | null | undefined, convention: DecimalConvention = null): MoneyParse {
  const text = clean(raw)

  if (text === '') return { ok: false, reason: 'EMPTY' }
  const shape = shapeOf(text)

  if (!shape) return invalid
  // 3c: el separador de miles de esta celda es el decimal del archivo (o el archivo mezcla ambos) → no se adivina.
  if (shape.doubtful && (convention === shape.doubtful || convention === 'MIXED')) return { ok: false, reason: 'AMBIGUOUS' }
  const canonical = `${shape.whole.replace(/^0+(?=\d)/, '')}${shape.decimals ? `.${shape.decimals}` : ''}`

  try {
    const value = minor(canonical, 'amount')

    if (value > MONEY_MAX_MINOR) return invalid

    return { ok: true, value: formatMinor(value) }
  } catch {
    return invalid
  }
}

/** Decimal canónico con signo: `formatMinor` no admite negativos y una pérdida lo es. */
export const formatSignedMinor = (value: bigint): string => (value < 0n ? `-${formatMinor(-value)}` : formatMinor(value))

/** División entera con redondeo half-up (la mitad se aleja de cero, también en negativos). */
export function divideHalfUp (numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('divideHalfUp: divisor no positivo')
  const negative = numerator < 0n
  const absolute = negative ? -numerator : numerator
  const quotient = (absolute * 2n + denominator) / (denominator * 2n)

  return negative ? -quotient : quotient
}

/** Porcentaje con dos decimales (half-up) a partir de puntos básicos: 3333n → "33.33", -250n → "-2.50". */
export function formatBasisPoints (basisPoints: bigint): string {
  const negative = basisPoints < 0n
  const absolute = negative ? -basisPoints : basisPoints

  return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`
}

/** "25", "25.5", "25,50" → puntos básicos (2550n). Rechaza fuera de 0–100 o más de dos decimales. */
export function parsePercentToBasisPoints (raw: string | null | undefined): bigint | null {
  const text = String(raw ?? '').trim().replace(/%$/, '').trim().replace(',', '.')

  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null
  const [whole, decimals = ''] = text.split('.')
  const basisPoints = BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0'))

  return basisPoints > 10_000n ? null : basisPoints
}
