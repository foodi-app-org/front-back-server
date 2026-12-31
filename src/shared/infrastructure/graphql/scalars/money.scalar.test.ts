/** @jest-environment node */
import { makeExecutableSchema } from '@graphql-tools/schema'
import { graphql } from 'graphql'

import resolvers from '../resolvers'
import { typeDefs } from '../typeDefs'
import { moneyScalar } from './money.scalar'

/** Suma en centavos con BigInt: el contrato Money no pasa nunca por Float. */
const toCents = (value: string): bigint => {
  const [int, frac = ''] = value.replace('-', '').split('.')
  const cents = BigInt(int) * BigInt(100) + BigInt((frac + '00').slice(0, 2))

  return value.startsWith('-') ? -cents : cents
}
const fromCents = (cents: bigint): string => `${cents < BigInt(0) ? '-' : ''}${(cents < BigInt(0) ? -cents : cents) / BigInt(100)}.${String((cents < BigInt(0) ? -cents : cents) % BigInt(100)).padStart(2, '0')}`
const schema = makeExecutableSchema({
  typeDefs: 'scalar Money\ntype Query { sum(a: Money!, b: Money!): Money! }',
  resolvers: { Money: moneyScalar, Query: { sum: (_: unknown, { a, b }: { a: string, b: string }) => fromCents(toCents(a) + toCents(b)) } }
})

describe('R9.10 scalar Money (contrato)', () => {
  it('round trip "0.1" + "0.2" = "0.30" (variables y literales), sin float', async () => {
    expect(0.1 + 0.2).not.toBe(0.3)
    const byVars = await graphql({ schema, source: 'query($a: Money!, $b: Money!) { sum(a: $a, b: $b) }', variableValues: { a: '0.1', b: '0.2' } })

    expect(byVars).toEqual({ data: { sum: '0.30' } })
    const byLiteral = await graphql({ schema, source: '{ sum(a: "0.1", b: "0.2") }' })

    expect(byLiteral).toEqual({ data: { sum: '0.30' } })
  })

  it('rechaza Float (literal y variable) y strings no decimales', async () => {
    expect((await graphql({ schema, source: '{ sum(a: 0.1, b: "0.2") }' })).errors?.[0].message).toMatch(/Money inválido/)
    expect((await graphql({ schema, source: 'query($a: Money!) { sum(a: $a, b: "0") }', variableValues: { a: 0.1 } })).errors?.[0].message).toMatch(/Money inválido/)
    expect(() => moneyScalar.serialize('1e3')).toThrow(/Money inválido/)
    expect(moneyScalar.serialize('1234.50')).toBe('1234.50')
    // Formato uniforme: todo con 2 decimales.
    expect(moneyScalar.serialize('5700')).toBe('5700.00')
    expect(moneyScalar.serialize('0.1')).toBe('0.10')
    expect(moneyScalar.parseValue(15)).toBe('15.00')
  })

  it('registrado en el schema central', () => {
    const central = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const money = central.getType('Money') as typeof moneyScalar

    expect(money.serialize('0.30')).toBe('0.30')
    expect(() => money.serialize(0.123)).toThrow(/Money inválido/)
  })

  it('salida desde el dominio (centavos / 100): formatea exacto con 2 decimales; más decimales falla', () => {
    expect(moneyScalar.serialize(26666.67)).toBe('26666.67')
    expect(moneyScalar.serialize(-633.33)).toBe('-633.33')
    expect(moneyScalar.serialize(30 / 100)).toBe('0.30')
    expect(moneyScalar.serialize(5700)).toBe('5700.00')
    // Sin tolerancia de float: más allá de ~1e12 centavos el float no representa los centavos → se rechaza.
    expect(moneyScalar.serialize(99999999999.99)).toBe('99999999999.99')
    // H10: error de representación → centavo más cercano; fracción real de centavo → rechazo.
    expect(moneyScalar.serialize(0.1 + 0.2)).toBe('0.30')
    expect(moneyScalar.serialize(-(0.1 + 0.2))).toBe('-0.30')
    expect(moneyScalar.serialize(1.1 * 3)).toBe('3.30')
    expect(() => moneyScalar.serialize(0.125)).toThrow(/Money inválido/)
    expect(() => moneyScalar.serialize(1e21)).toThrow(/Money inválido/)
    // Strings: más de 2 decimales se normalizan si son exactos; si no, se rechazan.
    expect(moneyScalar.serialize('12.3400')).toBe('12.34')
    expect(() => moneyScalar.serialize('12.345')).toThrow(/Money inválido/)
    expect(moneyScalar.parseValue('-0.100')).toBe('-0.10')
    expect(() => moneyScalar.serialize(1.005)).toThrow(/Money inválido/)
    expect(() => moneyScalar.serialize(Number.NaN)).toThrow(/Money inválido/)
  })

  it('R9.10: los montos fiscales del schema de taxes son Money (no Float); tasas y conteos no', () => {
    const central = makeExecutableSchema({ typeDefs, resolvers: resolvers as never })
    const typeOf = (type: string, field: string) => String((central.getType(type) as unknown as { getFields(): Record<string, { type: unknown }> }).getFields()[field].type)
    const money: Array<[string, string[]]> = [
      ['ProductTaxPreview', ['amountPerUnit', 'base', 'tax']],
      ['TaxReportRow', ['salesBase', 'salesTax', 'refundBase', 'refundTax', 'netBase', 'netTax']],
      ['TaxFamilyTotal', ['netTax']], ['TaxReportTotals', ['netBase', 'netTax']],
      ['TaxReconciliationLine', ['reportNetTax', 'ledgerNetTax', 'difference', 'timingAdjustment', 'unexplainedDifference']],
      ['TaxActivityRow', ['salesBase', 'salesTax']]
    ]

    for (const [type, fields] of money) for (const field of fields) expect([type, field, typeOf(type, field).replace('!', '')]).toEqual([type, field, 'Money'])
    expect(typeOf('TaxReportRow', 'rate')).toBe('Float!')
    expect(typeOf('TaxReportRow', 'saleCount')).toBe('Int!')
  })
})
