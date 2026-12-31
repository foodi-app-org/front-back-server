import {
 detectDecimalConvention, divideHalfUp, formatBasisPoints, formatSignedMinor, parseMoney, parsePercentToBasisPoints
} from './money'
import {
 normalizeRow, parseSupplyType, resolveTaxCode, sanitizeRaw
} from './normalize-row'
import type { RawRow } from './product-import'

const value = (raw: string, convention: Parameters<typeof parseMoney>[1] = null) => {
  const parsed = parseMoney(raw, convention)

  return parsed.ok ? parsed.value : parsed.reason
}

describe('parseMoney: montos escritos a mano', () => {
  it.each([
    ['1250', '1250.00'],
    ['1250.5', '1250.50'],
    ['1250,5', '1250.50'],
    ['1.250,50', '1250.50'],
    ['1,250.50', '1250.50'],
    ['$ 1.250', '1250.00'],
    ['$1,250', '1250.00'],
    ['1.250.000', '1250000.00'],
    ['1,250,000.5', '1250000.50'],
    ['COP 3500', '3500.00'],
    ['3500 COP', '3500.00'],
    [' 12,50 ', '12.50'],
    ['0125', '125.00'],
    ['0', '0.00'],
    ['0,5', '0.50'],
    ['999999999999.99', '999999999999.99']
  ])('%s → %s', (raw, expected) => { expect(value(raw)).toBe(expected) })

  it.each(['abc', '-5', '1e3', '1250.', '.5', '1.2500', '0.500', '1250.500', '1.25,0,5', '1,25.50', '12.34.56', '1.250,505', '1.250.50', '(100)', '1 250x', '1000000000000'])(
    'rechaza %s', raw => { expect(value(raw)).toBe('INVALID') })

  it('vacío no es cero', () => {
    expect(value('')).toBe('EMPTY')
    expect(value('  $ ')).toBe('EMPTY')
    expect(parseMoney(null)).toEqual({ ok: false, reason: 'EMPTY' })
  })

  it('«1.250» es mil doscientos cincuenta si el archivo usa coma decimal o no hay otra señal; con punto decimal es ambiguo', () => {
    expect(value('1.250', null)).toBe('1250.00')
    expect(value('1.250', ',')).toBe('1250.00')
    expect(value('1.250', '.')).toBe('AMBIGUOUS')
    expect(value('1.250', 'MIXED')).toBe('AMBIGUOUS')
    expect(value('1,250', null)).toBe('1250.00')
    expect(value('1,250', '.')).toBe('1250.00')
    expect(value('1,250', ',')).toBe('AMBIGUOUS')
    // Las celdas sin duda no dependen de la convención.
    expect(value('1.250,50', '.')).toBe('1250.50')
    expect(value('1250.5', ',')).toBe('1250.50')
    expect(value('1.250.000', '.')).toBe('1250000.00')
  })

  it('detecta la convención decimal del archivo con las celdas no ambiguas', () => {
    expect(detectDecimalConvention(['1250', '1.250', null, ''])).toBeNull()
    expect(detectDecimalConvention(['1.250', '12,5'])).toBe(',')
    expect(detectDecimalConvention(['1.250,50', '3.000'])).toBe(',')
    expect(detectDecimalConvention(['$ 1,250.50', 'x'])).toBe('.')
    expect(detectDecimalConvention(['12,5', '12.5'])).toBe('MIXED')
  })
})

describe('aritmética exacta', () => {
  it('divide con half-up, también en negativos', () => {
    expect(divideHalfUp(5n, 2n)).toBe(3n)
    expect(divideHalfUp(-5n, 2n)).toBe(-3n)
    expect(divideHalfUp(7n, 3n)).toBe(2n)
    expect(divideHalfUp(8n, 3n)).toBe(3n)
    expect(divideHalfUp(0n, 3n)).toBe(0n)
    expect(() => divideHalfUp(1n, 0n)).toThrow(RangeError)
  })

  it('formatea porcentajes y montos con signo', () => {
    expect(formatBasisPoints(3333n)).toBe('33.33')
    expect(formatBasisPoints(5n)).toBe('0.05')
    expect(formatBasisPoints(-250n)).toBe('-2.50')
    expect(formatSignedMinor(-150n)).toBe('-1.50')
    expect(formatSignedMinor(150n)).toBe('1.50')
  })

  it('lee el margen objetivo entre 0 y 100 con máximo dos decimales', () => {
    expect(parsePercentToBasisPoints('25')).toBe(2500n)
    expect(parsePercentToBasisPoints('25,5 %')).toBe(2550n)
    expect(parsePercentToBasisPoints('0')).toBe(0n)
    expect(parsePercentToBasisPoints('100')).toBe(10_000n)
    for (const bad of ['100.01', '-1', '25.555', 'abc', '', null]) expect(parsePercentToBasisPoints(bad)).toBeNull()
  })
})

describe('normalizeRow', () => {
  const raw = (patch: Partial<RawRow> = {}): RawRow => ({ name: 'Arroz', barcode: null, sku: null, category: null, salePrice: null, unitCost: null, quantity: null, supplier: null, supplierSku: null, taxCode: null, purchaseTaxCode: null, costIncludesTax: null, ...patch })
  const codes = (patch: Partial<RawRow>, convention: Parameters<typeof normalizeRow>[1] = null) => normalizeRow(raw(patch), convention).issues.map(issue => `${issue.level}:${issue.code}:${issue.field}`)

  it('recorta, compacta espacios y conserva el código de barras como texto con ceros iniciales', () => {
    const { row, issues } = normalizeRow(raw({ name: '  Arroz   Diana  500g ', barcode: ' 0007701234 ', sku: ' arr-01 ', category: ' Granos  y  cereales ', salePrice: '$ 3.500', unitCost: '2100,5', quantity: 12, supplier: ' Andina ', supplierSku: ' A-1 ', taxCode: 'iva 19%' }))

    expect(issues).toEqual([])
    expect(row).toEqual({ name: 'Arroz Diana 500g', barcode: '0007701234', sku: 'ARR-01', category: 'Granos y cereales', salePrice: '3500.00', unitCost: '2100.50', quantity: 12, supplier: 'Andina', supplierSku: 'A-1', taxCode: 'IVA_19', purchaseTaxCode: null, costIncludesTax: null })
  })

  it('un precio o costo ausente es null, nunca cero', () => {
    const { row, issues } = normalizeRow(raw({ salePrice: '', unitCost: null }))

    expect(row).toMatchObject({ salePrice: null, unitCost: null, quantity: null })
    expect(issues).toEqual([])
  })

  it('reporta cada celda inválida como error de su campo', () => {
    expect(codes({ name: '   ' })).toEqual(['ERROR:NAME_REQUIRED:name'])
    expect(codes({ name: 'x'.repeat(256) })).toEqual(['ERROR:NAME_TOO_LONG:name'])
    expect(codes({ name: 'x'.repeat(255) })).toEqual([])
    expect(codes({ barcode: '1'.repeat(51) })).toEqual(['ERROR:BARCODE_TOO_LONG:barcode'])
    expect(codes({ barcode: '1'.repeat(50) })).toEqual([])
    expect(codes({ barcode: '7.70123E+12' })).toEqual(['ERROR:BARCODE_INVALID:barcode'])
    expect(codes({ sku: 's'.repeat(101) })).toEqual(['ERROR:SKU_TOO_LONG:sku'])
    expect(codes({ salePrice: 'mil' })).toEqual(['ERROR:MONEY_INVALID:salePrice'])
    expect(codes({ unitCost: '-10' })).toEqual(['ERROR:MONEY_INVALID:unitCost'])
    expect(codes({ salePrice: '1.250' }, '.')).toEqual(['ERROR:MONEY_INVALID:salePrice'])
    expect(codes({ quantity: -1 })).toEqual(['ERROR:QUANTITY_INVALID:quantity'])
    expect(codes({ quantity: 1.5 })).toEqual(['ERROR:QUANTITY_INVALID:quantity'])
    expect(codes({ quantity: 1_000_001 })).toEqual(['ERROR:QUANTITY_TOO_LARGE:quantity'])
    expect(codes({ quantity: 1_000_000 })).toEqual([])
    expect(codes({ quantity: 0 })).toEqual([])
    expect(codes({ supplierSku: 'r'.repeat(61) })).toEqual(['ERROR:SUPPLIER_SKU_TOO_LONG:supplierSku'])
    expect(codes({ taxCode: 'IVA 16%' })).toEqual(['ERROR:TAX_UNKNOWN:taxCode'])
  })

  it('reconoce el impuesto por código o por etiqueta', () => {
    expect(resolveTaxCode('IVA_19')).toBe('IVA_19')
    expect(resolveTaxCode('iva 5%')).toBe('IVA_5')
    expect(resolveTaxCode('Impuesto al consumo 8%')).toBe('INC_8')
    expect(resolveTaxCode('no gravado')).toBe('NO_GRAVADO')
    expect(resolveTaxCode('otro')).toBeNull()
    expect(resolveTaxCode(null)).toBeNull()
  })

  it('sanitizeRaw acota las celdas y no convierte el código de barras', () => {
    const cell = sanitizeRaw({ name: ` ${'n'.repeat(400)} `, barcode: '00123', quantity: 3, salePrice: '' })

    expect(cell.name).toHaveLength(300)
    expect(cell).toMatchObject({ barcode: '00123', quantity: 3, salePrice: null, sku: null })
    expect(normalizeRow(cell).issues.map(issue => issue.code)).toEqual(['NAME_TOO_LONG'])
  })
})

describe('normalizeRow — impuesto de compra (D-01)', () => {
  const base = { name: 'Arroz', barcode: null, sku: null, category: null, salePrice: null, unitCost: '10000', quantity: 10, supplier: null, supplierSku: null, taxCode: 'IVA 19%' }

  it('el impuesto de compra es independiente del de venta; vacío = no declarado; la etiqueta o el código valen', () => {
    expect(normalizeRow({ ...base, purchaseTaxCode: 'IVA 5%', costIncludesTax: null }).row).toMatchObject({ taxCode: 'IVA_19', purchaseTaxCode: 'IVA_5', costIncludesTax: null })
    expect(normalizeRow({ ...base, purchaseTaxCode: null, costIncludesTax: null }).row.purchaseTaxCode).toBeNull()
    expect(normalizeRow({ ...base, purchaseTaxCode: 'Excluido de IVA', costIncludesTax: 'No' }).row).toMatchObject({ purchaseTaxCode: 'IVA_EXCLUIDO', costIncludesTax: false })
    expect(normalizeRow({ ...base, purchaseTaxCode: 'IVA_19', costIncludesTax: 'sí' }).row.costIncludesTax).toBe(true)
  })
  it('valores no reconocidos son incidencias, nunca cero ni «sin IVA»', () => {
    const bad = normalizeRow({ ...base, purchaseTaxCode: 'IVA 16%', costIncludesTax: 'tal vez' })

    expect(bad.row).toMatchObject({ purchaseTaxCode: null, costIncludesTax: null })
    expect(bad.issues.map(issue => issue.code)).toEqual(['PURCHASE_TAX_UNKNOWN', 'COST_INCLUDES_TAX_INVALID'])
  })

  it('el tipo de producto es opcional: se reconoce por su nombre y uno desconocido solo avisa', () => {
    expect(['Preparado', 'lo compro para vender', '', null].map(parseSupplyType)).toEqual(['PREPARED', 'PURCHASED', null, null])
    const { issues } = normalizeRow(sanitizeRaw({ ...base, supplyType: 'Bebida' }))

    expect(issues.filter(issue => issue.field === 'supplyType')).toMatchObject([{ code: 'SUPPLY_TYPE_UNKNOWN', level: 'WARNING' }])
    expect(normalizeRow(sanitizeRaw({ ...base, supplyType: null })).issues.filter(issue => issue.field === 'supplyType')).toEqual([])
  })
})
