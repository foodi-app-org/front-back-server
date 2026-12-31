import {
 buildSkuPrefix, formatSku, generateUniqueSku, normalizeSku, parseSkuSequence
} from './sku.service'

describe('sku.service', () => {
  it('prefijo: 3 letras sin tildes; PRD sin categoría; relleno con X', () => {
    expect(buildSkuPrefix('Hamburguesas')).toBe('HAM')
    expect(buildSkuPrefix('Ñoquis caseros')).toBe('NOQ')
    expect(buildSkuPrefix('7 Up')).toBe('UPX')
    expect(buildSkuPrefix('')).toBe('PRD')
    expect(buildSkuPrefix(null)).toBe('PRD')
  })

  it('formato y lectura del consecutivo', () => {
    expect(formatSku('HAM', 123)).toBe('HAM-000123')
    expect(formatSku('HAM', 1234567)).toBe('HAM-1234567')
    expect(parseSkuSequence('BEB-000042')).toBe(42)
    expect(parseSkuSequence('4RbJqEkpO7')).toBeNull()
    expect(normalizeSku('  ab-1 ')).toBe('AB-1')
  })

  it('genera el siguiente libre', async () => {
    const taken = new Set(['HAM-000006'])
    const sku = await generateUniqueSku({ prefix: 'HAM', lastSequence: 5, exists: async (code) => taken.has(code) })

    expect(sku).toBe('HAM-000007')
  })
})
