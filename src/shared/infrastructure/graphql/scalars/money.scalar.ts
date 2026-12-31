import {
 GraphQLError, GraphQLScalarType, Kind
} from 'graphql'

/**
 * R9.10 (ARC-3/D-01): monto decimal exacto como string. Acepta string decimal (o entero seguro en JSON),
 * nunca un Float: 0.1 + 0.2 no se representa en binario. Serializa el string normalizado tal cual
 * (DECIMAL de Postgres llega como string); la aritmética se hace en el dominio con unidades menores.
 */
const DECIMAL = /^(-?)(\d{1,16})(?:\.(\d{1,4}))?$/
const invalid = (value: unknown): GraphQLError =>
  new GraphQLError(`Money inválido: se espera un decimal en string (p. ej. "1234.50"), llegó ${JSON.stringify(value)}`)
/**
 * Decimal en texto → forma canónica con 2 decimales ("5700" → "5700.00", "12.3400" → "12.34").
 * Decimales significativos más allá del centavo ("12.345") → null: no se redondea un texto.
 */
const normalize = (raw: string): string | null => {
  const match = DECIMAL.exec(raw.trim())

  if (!match) return null
  const [, sign, int, frac = ''] = match

  if (/[^0]/.test(frac.slice(2))) return null

  return `${sign}${int}.${frac.slice(0, 2).padEnd(2, '0')}`
}
const parse = (value: unknown): string => {
  const normalized = typeof value === 'number' && Number.isSafeInteger(value)
    ? `${value}.00`
    : typeof value === 'string' ? normalize(value) : null

  if (normalized === null) throw invalid(value)

  return normalized
}
/** Tolerancia de representación: 1e-9 pesos (= 1e-7 centavos) o el error relativo del double, el mayor. */
const centsTolerance = (scaled: number): number => Math.max(1e-7, Math.abs(scaled) * 4 * Number.EPSILON)
/**
 * Salida (H10 lote 5): el dominio expone `centavos / 100` como number. Se redondea a centavos half-up (lejos
 * de cero) solo si el valor está a menos de 1e-9 pesos de un centavo (error de representación, p. ej.
 * 0.1 + 0.2); un valor realmente fraccionario de centavo (1.005, 0.123) o fuera de rango se rechaza.
 * Todo sale con 2 decimales.
 */
const serialize = (value: unknown): string => {
  if (typeof value !== 'number') return parse(value)
  if (!Number.isFinite(value)) throw invalid(value)
  const scaled = value * 100
  const cents = Math.sign(scaled) * Math.round(Math.abs(scaled))

  if (!Number.isSafeInteger(cents) || Math.abs(scaled - cents) > centsTolerance(scaled)) throw invalid(value)
  const abs = Math.abs(cents)

  return `${cents < 0 ? '-' : ''}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

export const moneyScalar = new GraphQLScalarType({
  name: 'Money',
  description: 'Monto decimal exacto como string ("1234.50"). Nunca Float.',
  serialize,
  parseValue: parse,
  parseLiteral: ast => {
    if (ast.kind === Kind.STRING || ast.kind === Kind.INT) return parse(ast.kind === Kind.INT ? Number(ast.value) : ast.value)
    throw new GraphQLError('Money inválido: usa un string decimal, no un Float')
  }
})
