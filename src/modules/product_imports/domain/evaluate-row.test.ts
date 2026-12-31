import type { TaxProfile } from '@modules/taxes/domain/tax-profile'

import {
 buildCatalogIndex, buildCategoryIndex, buildCodeIndex, buildSupplierIndex, evaluateRow,type EvaluationContext
} from './evaluate-row'
import { normalizeRow } from './normalize-row'
import type {
 CatalogProduct, ImportDocument, RawRow, RowDecisions
} from './product-import'
import {
 computeRowProfit, summarizeImport,type SummaryFacts
} from './profitability'

const AT = new Date('2026-12-11T15:00:00Z')
const profile = (patch: Partial<TaxProfile> = {}): TaxProfile => ({
  taxEnabled: true, activity: null, activitySource: null, primaryActivity: null, regime: null, vatResponsible: true,
  defaultTaxCode: 'IVA_19', pricesIncludeTax: true, deliveryTaxable: false, ...patch
})
const product = (patch: Partial<CatalogProduct> & { id: string }): CatalogProduct => ({
  name: patch.id, sku: null, barcode: null, state: 1, stock: 0, salePrice: null, categoryId: null, taxCode: null, priceIncludesTax: null, ...patch
})
const PRODUCTS = [
  product({ id: 'p-arroz', name: 'Arroz Diana', sku: 'ARR-000001', barcode: '0770100', stock: 10, salePrice: '11900.00', categoryId: 'c-granos' }),
  product({ id: 'p-aceite', name: 'Aceite Girasol', sku: 'ACE-000002', barcode: '0770200', stock: 4, salePrice: '20000.00' }),
  product({ id: 'p-cafe', name: 'Café Águila', sku: 'CAF-000003', stock: 2, salePrice: '15000.00' }),
  product({ id: 'p-cafe-2', name: 'CAFE AGUILA', sku: 'CAF-000004', state: -1 }),
  product({ id: 'p-panela', name: 'Panela', sku: 'PAN-000005', barcode: '0770500', state: 0 })
]
const DOCUMENT: ImportDocument = { key: 'F-1', supplierId: 's-andina', docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '100', issueDate: '2026-12-01', dueDate: null }
const context = (patch: Partial<EvaluationContext> = {}): EvaluationContext => ({
  canManageTax: false,
  at: AT,
  taxProfile: profile(),
  targetMarginBps: null,
  catalog: buildCatalogIndex(PRODUCTS, [{ supplierId: 's-andina', supplierSku: 'AND-77', productId: 'p-aceite' }]),
  categories: buildCategoryIndex([
    { id: 'c-granos', name: 'Granos', taxCode: null, activityCode: null },
    { id: 'c-bebidas', name: 'Bebidas', taxCode: 'IVA_5', activityCode: null },
    { id: 'c-aseo-1', name: 'Aseo', taxCode: null, activityCode: null },
    { id: 'c-aseo-2', name: 'ASEO', taxCode: null, activityCode: null }
  ]),
  suppliers: buildSupplierIndex([
    { id: 's-andina', name: 'Distribuidora Andina', tradeName: 'Andina', docNumber: '800197268', active: true },
    { id: 's-viejo', name: 'Proveedor Viejo', tradeName: null, docNumber: '900', active: false }
  ]),
  documents: new Map([[DOCUMENT.key, DOCUMENT]]),
  layers: new Map([['p-arroz', { qtyOnHand: 10, valueMinor: 6_000_000n }]]),
  codes: buildCodeIndex([]),
  ...patch
})
const run = (raw: Partial<RawRow>, decisions: RowDecisions = {}, ctx: EvaluationContext = context(), rowNumber = 2) => {
  const { row, issues } = normalizeRow({ name: 'Producto nuevo', barcode: null, sku: null, category: null, salePrice: null, unitCost: null, quantity: null, supplier: null, supplierSku: null, taxCode: null, purchaseTaxCode: null, costIncludesTax: null, ...raw })

  return evaluateRow({ rowNumber, row, formatIssues: issues, decisions }, ctx)
}
const codes = (result: ReturnType<typeof run>) => result.issues.map(issue => `${issue.level}:${issue.code}`)

describe('clasificación y coincidencias', () => {
  it('sin coincidencias es NEW y se crea', () => {
    expect(run({ salePrice: '5000' })).toMatchObject({ kind: 'NEW', state: 'READY', action: 'CREATE', stockMode: 'NONE', quantityMode: 'ADD', updateFields: [], matches: [], matchProductId: null, currentStock: null, resultingStock: 0 })
  })

  it('código de barras exacto → EXISTING con coincidencia exacta; UPDATE sin campos no cambia nada', () => {
    const result = run({ name: 'Otro nombre', barcode: '0770100', salePrice: '99999', category: 'No existe', taxCode: 'IVA_5' }, { updateFields: [] })

    expect(result).toMatchObject({ kind: 'EXISTING', state: 'READY', action: 'UPDATE', updateFields: [], matchProductId: 'p-arroz', currentStock: 10, resultingStock: 10, categoryId: null })
    expect(result.matches).toEqual([{ productId: 'p-arroz', name: 'Arroz Diana', sku: 'ARR-000001', barcode: '0770100', reason: 'BARCODE', exact: true, stock: 10, salePrice: '11900.00' }])
    // Precio, categoría e impuesto de la fila se ignoran: la rentabilidad usa el precio del catálogo.
    expect(codes(result)).toEqual(['WARNING:NO_CHANGES'])
    expect(result.profit).toMatchObject({ salePrice: '11900.00', saleBase: '10000.00', taxAmount: '1900.00', taxCode: 'IVA_19', status: 'UNKNOWN' })
  })

  it('SKU exacto → EXISTING; el código de barras conserva ceros: «770100» no es «0770100»', () => {
    expect(run({ sku: ' arr-000001 ' })).toMatchObject({ kind: 'EXISTING', matchProductId: 'p-arroz', matches: [expect.objectContaining({ reason: 'SKU', exact: true })] })
    expect(run({ barcode: '770100' })).toMatchObject({ kind: 'NEW', action: 'CREATE' })
  })

  it('código de barras y SKU de productos distintos → AMBIGUOUS, no crea ni fusiona', () => {
    const result = run({ barcode: '0770100', sku: 'ACE-000002' })

    expect(result).toMatchObject({ kind: 'AMBIGUOUS', state: 'NEEDS_DECISION', action: 'SKIP', matchProductId: null })
    expect(result.matches.map(match => [match.productId, match.exact])).toEqual([['p-arroz', true], ['p-aceite', true]])
    expect(run({ barcode: '0770100', sku: 'ACE-000002' }, { action: 'CREATE' })).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ code: 'CODE_TAKEN' })] })
    expect(run({ barcode: '0770100', sku: 'ACE-000002' }, { matchProductId: 'p-arroz' })).toMatchObject({ state: 'BLOCKED', issues: expect.arrayContaining([expect.objectContaining({ code: 'MATCH_CONFLICT', field: 'sku' })]) })
  })

  it('nombre plegado igual → AMBIGUOUS con candidatos; el usuario decide si es nuevo o cuál es', () => {
    const result = run({ name: '  cafe  aguila ' })

    expect(result).toMatchObject({ kind: 'AMBIGUOUS', state: 'NEEDS_DECISION', action: 'SKIP', matchProductId: null })
    expect(result.matches.map(match => [match.productId, match.reason, match.exact])).toEqual([['p-cafe', 'NAME', false], ['p-cafe-2', 'NAME', false]])
    expect(codes(result)).toEqual(['WARNING:AMBIGUOUS_MATCH', 'WARNING:MATCH_INACTIVE'])
    expect(run({ name: 'cafe aguila', salePrice: '100' }, { action: 'CREATE' })).toMatchObject({ kind: 'NEW', state: 'READY', action: 'CREATE', matchProductId: null })
    expect(run({ name: 'cafe aguila' }, { matchProductId: 'p-cafe' })).toMatchObject({ kind: 'EXISTING', state: 'READY', action: 'UPDATE', matchProductId: 'p-cafe', currentStock: 2 })
    expect(run({ name: 'cafe aguila' }, { action: 'SKIP' })).toMatchObject({ state: 'SKIPPED', action: 'SKIP', issues: [] })
    // La ñ no equivale a la n.
    expect(run({ name: 'Pañela' })).toMatchObject({ kind: 'NEW' })
  })

  it('referencia de proveedor exacta con ese proveedor → candidato no exacto', () => {
    const result = run({ name: 'Aceite 1L', supplier: 'andina', supplierSku: 'and-77' })

    expect(result).toMatchObject({ kind: 'AMBIGUOUS', state: 'NEEDS_DECISION', supplierId: 's-andina' })
    expect(result.matches).toEqual([expect.objectContaining({ productId: 'p-aceite', reason: 'SUPPLIER_SKU', exact: false })])
    // Sin proveedor resuelto la referencia no identifica nada.
    expect(run({ name: 'Aceite 1L', supplierSku: 'and-77' })).toMatchObject({ kind: 'NEW' })
  })

  it('filas con el mismo código: todas menos la primera son DUPLICATE_IN_FILE', () => {
    const codeIndex = buildCodeIndex([{ rowNumber: 5, barcode: '999', sku: null }, { rowNumber: 3, barcode: '999', sku: 'X-1' }, { rowNumber: 8, barcode: null, sku: 'X-1' }])
    const ctx = context({ codes: codeIndex })

    expect(run({ barcode: '999', sku: 'X-1', salePrice: '10' }, {}, ctx, 3)).toMatchObject({ kind: 'NEW', state: 'READY' })
    const second = run({ barcode: '999', salePrice: '10' }, {}, ctx, 5)

    expect(second).toMatchObject({ kind: 'DUPLICATE_IN_FILE', state: 'BLOCKED' })
    expect(second.issues[0]).toMatchObject({ level: 'ERROR', code: 'DUPLICATE_IN_FILE', field: 'barcode', message: expect.stringContaining('fila 3') })
    expect(run({ sku: 'x-1', salePrice: '10' }, {}, ctx, 8)).toMatchObject({ kind: 'DUPLICATE_IN_FILE', issues: [expect.objectContaining({ field: 'sku' })] })
    expect(run({ barcode: '999' }, { action: 'SKIP' }, ctx, 5)).toMatchObject({ kind: 'DUPLICATE_IN_FILE', state: 'SKIPPED' })
  })

  it('coincidencia con producto inactivo o archivado: se reporta con advertencia', () => {
    expect(codes(run({ barcode: '0770500', unitCost: '100', quantity: 1 }))).toContain('WARNING:MATCH_INACTIVE')
    expect(run({ sku: 'CAF-000004' }).issues.find(issue => issue.code === 'MATCH_INACTIVE')?.message).toContain('archivado')
  })

  it('«es un producto nuevo» con un código que ya existe es error: no se duplica un código', () => {
    expect(run({ sku: 'ARR-000001', salePrice: '10' }, { action: 'CREATE' })).toMatchObject({ kind: 'EXISTING', state: 'BLOCKED', issues: [expect.objectContaining({ level: 'ERROR', code: 'CODE_TAKEN' })] })
  })

  it('decisiones inválidas del usuario bloquean la fila', () => {
    expect(codes(run({}, { matchProductId: 'nope' }))).toContain('ERROR:MATCH_NOT_FOUND')
    expect(run({}, { action: 'UPDATE' })).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ code: 'MATCH_REQUIRED' })] })
    expect(run({ barcode: '0770100' }, { action: 'CREATE' })).toMatchObject({ state: 'BLOCKED', action: 'UPDATE', issues: [expect.objectContaining({ code: 'CODE_TAKEN' })] })
  })
})

describe('reimportar una lista: nada cambia ni se suma sin preguntar', () => {
  const again = { barcode: '0770100', salePrice: '12500', unitCost: '6000', quantity: 10 }

  it('existencias y precio distintos esperan decisión y mientras tanto no entra nada', () => {
    const result = run(again)

    expect(result).toMatchObject({ state: 'NEEDS_DECISION', action: 'UPDATE', stockMode: 'NONE', unitsIn: 0, resultingStock: 10, updateFields: [] })
    expect(codes(result)).toEqual(['WARNING:EXISTING_PRICE_DECISION', 'WARNING:EXISTING_STOCK_DECISION'])
  })

  it('el total igual a lo que hay no duplica, y el precio se cambia en la misma fila', () => {
    expect(run(again, { quantityMode: 'SET', updateFields: ['SALE_PRICE'] })).toMatchObject({ state: 'READY', stockMode: 'NONE', unitsIn: 0, resultingStock: 10, updateFields: ['SALE_PRICE'] })
    expect(run(again, { quantityMode: 'SET', stockMode: 'OPENING', updateFields: [] })).toMatchObject({ state: 'READY', stockMode: 'NONE', unitsIn: 0 })
    expect(run(again, { quantityMode: 'ADD', updateFields: ['SALE_PRICE'] })).toMatchObject({ state: 'READY', stockMode: 'OPENING', unitsIn: 10, resultingStock: 20, updateFields: ['SALE_PRICE'] })
  })

  it('solo pregunta lo que hace falta', () => {
    expect(codes(run({ ...again, salePrice: '11900' }))).toEqual(['WARNING:EXISTING_STOCK_DECISION'])
    expect(codes(run({ ...again, quantity: null }))).toEqual(['WARNING:EXISTING_PRICE_DECISION'])
    expect(codes(run(again, { stockMode: 'NONE', updateFields: [] }))).toEqual(['WARNING:NO_CHANGES'])
    expect(run({ salePrice: '10', unitCost: '5', quantity: 3 })).toMatchObject({ kind: 'NEW', state: 'READY', stockMode: 'OPENING' })
    expect(codes(run(again, { stockMode: 'PURCHASE', documentKey: 'F-1' }))).not.toContain('WARNING:EXISTING_STOCK_DECISION')
  })
})

describe('mismo nombre en el archivo', () => {
  const warned = (rows: Array<{ barcode?: string }>) => {
    const codesIndex = buildCodeIndex(rows.map((row, index) => ({ rowNumber: index + 2, name: index === 0 ? 'Velón' : ' VELON ', sku: null, barcode: row.barcode ?? null })))

    return rows.map((row, index) => codes(run({ name: 'Velón', salePrice: '10', ...row }, {}, context({ codes: codesIndex }), index + 2)).includes('WARNING:DUPLICATE_NAME_IN_FILE'))
  }

  it('avisa en la segunda si alguna no tiene código; con códigos distintos son variantes', () => {
    expect(warned([{}, {}])).toEqual([false, true])
    expect(warned([{ barcode: '111' }, {}])).toEqual([false, true])
    expect(warned([{}, { barcode: '111' }])).toEqual([false, true])
    expect(warned([{ barcode: '111' }, { barcode: '222' }])).toEqual([false, false])
  })
})

describe('campos de un producto existente', () => {
  it('solo cambia lo que está en updateFields y valida cada campo pedido', () => {
    const ok = run({ barcode: '0770100', name: 'Arroz Diana 1kg', salePrice: '12500' }, { updateFields: ['SALE_PRICE', 'NAME'] })

    expect(ok).toMatchObject({ state: 'READY', updateFields: ['NAME', 'SALE_PRICE'], profit: expect.objectContaining({ salePrice: '12500.00' }) })
    expect(codes(run({ barcode: '0770100' }, { updateFields: ['SALE_PRICE'] }))).toEqual(['ERROR:PRICE_REQUIRED'])
    expect(run({ barcode: '0770100' }, { updateFields: ['CATEGORY'] })).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ level: 'WARNING', code: 'CATEGORY_REQUIRED' })] })
    expect(codes(run({ barcode: '0770100' }, { updateFields: ['TAX'] }, context({ canManageTax: true })))).toEqual(['ERROR:TAX_REQUIRED'])
    expect(codes(run({ sku: 'ARR-000001' }, { updateFields: ['BARCODE'] }))).toEqual(['ERROR:BARCODE_REQUIRED'])
  })

  it('los errores de formato de una celda que no se escribe no bloquean; si se pide el campo, sí', () => {
    const raw = { barcode: '0770100', name: '', salePrice: 'mil', taxCode: 'IVA 16%', unitCost: '6000', quantity: 5 }

    expect(run(raw, { quantityMode: 'ADD' })).toMatchObject({ state: 'READY', stockMode: 'OPENING', resultingStock: 15 })
    expect(codes(run(raw, { updateFields: ['SALE_PRICE'] }))).toContain('ERROR:MONEY_INVALID')
    expect(codes(run(raw, { updateFields: ['NAME'] }))).toContain('ERROR:NAME_REQUIRED')
    expect(codes(run({ ...raw, unitCost: 'x' }))).toContain('ERROR:MONEY_INVALID')
  })

  it('código de barras ya usado por OTRO producto', () => {
    const result = run({ sku: 'CAF-000003', barcode: '0770200' }, { matchProductId: 'p-cafe', updateFields: ['BARCODE'] })

    expect(codes(result)).toEqual(expect.arrayContaining(['ERROR:MATCH_CONFLICT', 'ERROR:BARCODE_TAKEN']))
    expect(run({ sku: 'CAF-000003', barcode: '0779999' }, { updateFields: ['BARCODE'] })).toMatchObject({ state: 'READY' })
  })
})

describe('categoría, proveedor e impuesto', () => {
  it('categoría: se resuelve por nombre plegado; si no existe requiere decisión', () => {
    expect(run({ category: ' GRANOS ' })).toMatchObject({ categoryId: 'c-granos', createCategory: false, unresolvedCategory: null })
    const missing = run({ category: 'Lácteos', salePrice: '10' })

    expect(missing).toMatchObject({ state: 'NEEDS_DECISION', categoryId: null, unresolvedCategory: 'Lácteos' })
    expect(codes(missing)).toEqual(['WARNING:CATEGORY_UNRESOLVED'])
    expect(run({ category: 'Lácteos', salePrice: '10' }, { createCategory: true })).toMatchObject({ state: 'READY', createCategory: true, categoryId: null })
    expect(run({ category: 'Lácteos', salePrice: '10' }, { categoryId: 'c-bebidas' })).toMatchObject({ state: 'READY', categoryId: 'c-bebidas', createCategory: false })
    expect(codes(run({ category: 'Lácteos' }, { categoryId: 'nope' }))).toContain('WARNING:CATEGORY_NOT_FOUND')
    expect(codes(run({ category: 'L' }, { createCategory: true }))).toContain('ERROR:CATEGORY_NAME_INVALID')
    expect(codes(run({}, { createCategory: true }))).toContain('ERROR:CATEGORY_NAME_REQUIRED')
    expect(run({ category: 'aseo', salePrice: '10' })).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ code: 'CATEGORY_AMBIGUOUS' })] })
    // Crear una categoría que ya existe usa la existente.
    expect(run({ category: 'granos', salePrice: '10' }, { createCategory: true })).toMatchObject({ categoryId: 'c-granos', createCategory: false })
  })

  it('proveedor: por nombre, nombre comercial o documento; solo es obligatorio si se necesita', () => {
    expect(run({ supplier: 'DISTRIBUIDORA ANDINA', salePrice: '10' })).toMatchObject({ supplierId: 's-andina', linkSupplier: true, state: 'READY' })
    expect(run({ supplier: '800197268', salePrice: '10' })).toMatchObject({ supplierId: 's-andina' })
    const unknown = run({ supplier: 'Nadie SAS', salePrice: '10' })

    expect(unknown).toMatchObject({ state: 'READY', supplierId: null, linkSupplier: false, unresolvedSupplier: 'Nadie SAS' })
    expect(codes(unknown)).toEqual(['WARNING:SUPPLIER_UNRESOLVED'])
    // Sin resolver y necesario: la fila espera la decisión, no se bloquea.
    expect(run({ supplier: 'Nadie SAS', salePrice: '10' }, { linkSupplier: true })).toMatchObject({ state: 'NEEDS_DECISION', linkSupplier: false, issues: [expect.objectContaining({ level: 'WARNING', code: 'SUPPLIER_UNRESOLVED' })] })
    expect(run({ supplier: 'Proveedor Viejo', salePrice: '10' }, { linkSupplier: true })).toMatchObject({ state: 'NEEDS_DECISION' })
    expect(run({ supplier: 'Nadie SAS', salePrice: '10' }, { linkSupplier: true, supplierId: 's-andina' })).toMatchObject({ state: 'READY', supplierId: 's-andina', linkSupplier: true })
    expect(codes(run({}, { supplierId: 's-viejo' }))).toContain('WARNING:SUPPLIER_INACTIVE')
    expect(codes(run({}, { supplierId: 'nope' }))).toContain('WARNING:SUPPLIER_NOT_FOUND')
    // En un producto existente el proveedor no se vincula solo.
    expect(run({ barcode: '0770100', supplier: 'Andina' })).toMatchObject({ supplierId: 's-andina', linkSupplier: false })
    expect(run({ barcode: '0770100', supplier: 'Andina' }, { linkSupplier: true })).toMatchObject({ linkSupplier: true, state: 'READY', issues: [] })
  })

  it('impuesto en una fila sin permiso fiscal bloquea solo esa fila', () => {
    const denied = run({ salePrice: '11900', taxCode: 'IVA_19' })

    expect(denied).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ level: 'ERROR', code: 'TAX_PERMISSION', field: 'taxCode' })] })
    expect(run({ salePrice: '11900' })).toMatchObject({ state: 'READY' })
    expect(run({ salePrice: '11900', taxCode: 'IVA_5' }, {}, context({ canManageTax: true }))).toMatchObject({ state: 'READY', profit: expect.objectContaining({ taxCode: 'IVA_5', saleBase: '11333.33', taxAmount: '566.67' }) })
    // En un existente el impuesto de la fila se ignora salvo que se pida actualizarlo.
    expect(run({ barcode: '0770100', taxCode: 'IVA_5' })).toMatchObject({ state: 'READY' })
    expect(codes(run({ barcode: '0770100', taxCode: 'IVA_5' }, { updateFields: ['TAX'] }))).toEqual(['ERROR:TAX_PERMISSION'])
  })

  it('mover un producto sin impuesto propio a una categoría con otra fiscalidad exige el permiso fiscal', () => {
    const decisions: RowDecisions = { updateFields: ['CATEGORY'] }

    expect(run({ barcode: '0770100', category: 'Bebidas' }, decisions)).toMatchObject({ state: 'BLOCKED', issues: [expect.objectContaining({ code: 'TAX_PERMISSION', field: 'category' })] })
    expect(run({ barcode: '0770100', category: 'Bebidas' }, decisions, context({ canManageTax: true }))).toMatchObject({ state: 'READY', categoryId: 'c-bebidas', profit: expect.objectContaining({ taxCode: 'IVA_5' }) })
    expect(run({ barcode: '0770100', category: 'Bebidas' }, decisions, context({ taxProfile: profile({ taxEnabled: false }) }))).toMatchObject({ state: 'READY' })
    expect(run({ barcode: '0770200', category: 'Granos' }, decisions)).toMatchObject({ state: 'READY', categoryId: 'c-granos' })
  })
})

describe('existencias', () => {
  it('cantidad > 0: OPENING si hay costo; sin costo espera decisión', () => {
    expect(run({ salePrice: '5000', unitCost: '3000', quantity: 4 })).toMatchObject({ state: 'READY', stockMode: 'OPENING', unitsIn: 4, resultingStock: 4, currentStock: null })
    const noCost = run({ salePrice: '5000', quantity: 4 })

    // Los importes de la fila son por su cantidad aunque la entrada espere decisión; el costo ausente sigue en null.
    expect(noCost).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'NONE', unitsIn: 0, resultingStock: 0, profit: expect.objectContaining({ potentialSale: '20000.00', investment: null, potentialProfit: null, taxAmount: '798.32' }) })
    expect(run({ salePrice: '5000', unitCost: '3000', quantity: 4 }, { stockMode: 'NONE' }).profit).toMatchObject({ potentialSale: '0.00', investment: '0.00', unitCost: '3000.00' })
    expect(codes(noCost)).toEqual(['WARNING:COST_REQUIRED'])
    expect(run({ salePrice: '5000', quantity: 4 }, { stockMode: 'NONE' })).toMatchObject({ state: 'READY', stockMode: 'NONE', unitsIn: 0 })
    expect(codes(run({ salePrice: '5000', quantity: 4 }, { stockMode: 'OPENING' }))).toEqual(['ERROR:COST_REQUIRED'])
    expect(run({ salePrice: '5000', quantity: 0, unitCost: '10' })).toMatchObject({ state: 'READY', stockMode: 'NONE' })
    expect(codes(run({ salePrice: '5000', unitCost: '10' }, { stockMode: 'OPENING' }))).toEqual(['ERROR:QUANTITY_REQUIRED'])
    expect(codes(run({ salePrice: '5000', unitCost: '0', quantity: 1 }))).toEqual(['WARNING:COST_ZERO'])
  })

  it('ADD suma; SET mayor entra por la diferencia; SET menor exige ADJUST', () => {
    expect(run({ barcode: '0770100', unitCost: '6000', quantity: 5 }, { quantityMode: 'ADD' })).toMatchObject({ quantityMode: 'ADD', stockMode: 'OPENING', unitsIn: 5, currentStock: 10, resultingStock: 15 })
    expect(run({ barcode: '0770100', unitCost: '6000', quantity: 14 }, { quantityMode: 'SET' })).toMatchObject({ stockMode: 'OPENING', unitsIn: 4, resultingStock: 14 })
    expect(run({ barcode: '0770100', unitCost: '6000', quantity: 10 }, { quantityMode: 'SET' })).toMatchObject({ stockMode: 'NONE', unitsIn: 0, resultingStock: 10 })
    // SET menor: el servidor fija ADJUST y espera el motivo.
    const lower = run({ barcode: '0770100', quantity: 3 }, { quantityMode: 'SET' })

    expect(lower).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'ADJUST', resultingStock: 3, unitsIn: 0, adjustReason: null })
    expect(codes(lower)).toEqual(['WARNING:ADJUST_REASON_REQUIRED'])
    expect(run({ barcode: '0770100', quantity: 3 }, { quantityMode: 'SET', adjustReason: ' Conteo físico ' })).toMatchObject({ state: 'READY', stockMode: 'ADJUST', unitsIn: 0, resultingStock: 3, adjustReason: 'Conteo físico', issues: [] })
    expect(run({ barcode: '0770100', quantity: 3 }, { quantityMode: 'SET', stockMode: 'ADJUST' })).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'ADJUST' })
    expect(codes(run({ barcode: '0770100', quantity: 3 }, { quantityMode: 'SET', adjustReason: 'm'.repeat(501) }))).toEqual(['ERROR:ADJUST_REASON_TOO_LONG'])
    expect(run({ barcode: '0770100', quantity: 3 }, { quantityMode: 'SET', stockMode: 'NONE', adjustReason: 'x' })).toMatchObject({ state: 'READY', stockMode: 'NONE', resultingStock: 10, adjustReason: null })
    // En un producto nuevo SET equivale a ADD: no hay existencias que bajar.
    expect(run({ salePrice: '10', unitCost: '5', quantity: 3 }, { quantityMode: 'SET' })).toMatchObject({ stockMode: 'OPENING', unitsIn: 3, resultingStock: 3 })
    expect(codes(run({ barcode: '0770100', quantity: 3, unitCost: '1' }, { quantityMode: 'SET', stockMode: 'OPENING' }))).toEqual(['ERROR:STOCK_DECREASE_INVALID'])
  })

  it('ADJUST solo baja existencias de productos existentes con cantidad SET', () => {
    expect(codes(run({ quantity: 3 }, { stockMode: 'ADJUST', quantityMode: 'SET' }))).toContain('ERROR:STOCK_ADJUST_INVALID')
    expect(codes(run({ barcode: '0770100', quantity: 3 }, { stockMode: 'ADJUST' }))).toEqual(['ERROR:STOCK_ADJUST_INVALID'])
    expect(codes(run({ barcode: '0770100', quantity: 30 }, { stockMode: 'ADJUST', quantityMode: 'SET' }))).toEqual(['ERROR:STOCK_ADJUST_INVALID'])
    expect(codes(run({ barcode: '0770100' }, { stockMode: 'ADJUST', quantityMode: 'SET' }))).toEqual(['ERROR:QUANTITY_REQUIRED'])
  })

  it('D-01: PURCHASE exige el impuesto de compra declarado; se completa en la revisión (espera decisión, no se supone cero)', () => {
    const base = { salePrice: '5000', unitCost: '3000', quantity: 2, supplier: 'Andina' }

    expect(run(base, { stockMode: 'PURCHASE', documentKey: 'F-1' })).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ level: 'WARNING', code: 'PURCHASE_TAX_REQUIRED', field: 'purchaseTaxCode' })] })
    expect(run({ ...base, purchaseTaxCode: 'IVA 16%' }, { stockMode: 'PURCHASE', documentKey: 'F-1' })).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ code: 'PURCHASE_TAX_UNKNOWN' })] })
    expect(run({ ...base, purchaseTaxCode: 'Excluido de IVA' }, { stockMode: 'PURCHASE', documentKey: 'F-1' })).toMatchObject({ state: 'READY', issues: [] })
    expect(run({ ...base, purchaseTaxCode: 'IVA 19%' }, { stockMode: 'PURCHASE', documentKey: 'F-1', purchaseDestination: 'OTRA' as never })).toMatchObject({ state: 'BLOCKED' })
    // Fuera de una compra el impuesto de compra no se exige.
    expect(run(base, {})).toMatchObject({ state: 'READY', stockMode: 'OPENING' })
  })

  it('PURCHASE exige proveedor resuelto, costo y documento del mismo proveedor', () => {
    const base = { salePrice: '5000', unitCost: '3000', quantity: 2, supplier: 'Andina', purchaseTaxCode: 'IVA 19%' }

    expect(run(base, { stockMode: 'PURCHASE', documentKey: ' F-1 ' })).toMatchObject({ state: 'READY', stockMode: 'PURCHASE', documentKey: 'F-1', supplierId: 's-andina', unitsIn: 2 })
    // La factura se registra en el paso 4: sin ella la fila espera decisión, no se bloquea (no impide avanzar desde el paso 2).
    expect(run(base, { stockMode: 'PURCHASE' })).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'PURCHASE', documentKey: null })
    expect(codes(run(base, { stockMode: 'PURCHASE' }))).toEqual(['WARNING:PURCHASE_DOCUMENT_REQUIRED'])
    // Un error propio de la revisión sigue bloqueando aunque también falte la factura.
    expect(run({ ...base, unitCost: null }, { stockMode: 'PURCHASE' })).toMatchObject({ state: 'BLOCKED' })
    expect(run({ ...base, taxCode: 'IVA 16%' }, { stockMode: 'PURCHASE', documentKey: ' F-1 ' })).toMatchObject({ state: 'NEEDS_DECISION', issues: [expect.objectContaining({ level: 'WARNING', code: 'TAX_UNKNOWN' })] })
    expect(codes(run(base, { stockMode: 'PURCHASE', documentKey: 'F-9' }))).toEqual(['WARNING:PURCHASE_DOCUMENT_UNKNOWN'])
    expect(run({ ...base, supplier: null }, { stockMode: 'PURCHASE', documentKey: 'F-1' })).toMatchObject({ state: 'NEEDS_DECISION', stockMode: 'PURCHASE', issues: [expect.objectContaining({ level: 'WARNING', code: 'SUPPLIER_UNRESOLVED' })] })
    // La clave de factura en una fila que no es compra se ignora.
    expect(run(base, { documentKey: 'F-9' })).toMatchObject({ state: 'READY', stockMode: 'OPENING', documentKey: null, issues: [] })
    expect(codes(run({ ...base, unitCost: null }, { stockMode: 'PURCHASE', documentKey: 'F-1' }))).toEqual(['ERROR:COST_REQUIRED'])
    const other = context({ documents: new Map([['F-1', { ...DOCUMENT, supplierId: 's-otro' }]]) })

    expect(codes(run(base, { stockMode: 'PURCHASE', documentKey: 'F-1' }, other))).toEqual(['WARNING:PURCHASE_DOCUMENT_SUPPLIER'])
  })
})

describe('rentabilidad', () => {
  const iva19 = { kind: 'TAX' as const, tax: { code: 'IVA_19' as const, kind: 'PERCENT' as const, rate: 19, included: true, deductible: true } }
  const input = (patch: Partial<Parameters<typeof computeRowProfit>[0]> = {}) => ({ salePrice: '11900.00', unitCost: '6000.00', units: 10, tax: iva19, layer: null, targetMarginBps: null, ...patch })

  it('base sin impuesto, utilidad, margen sobre la base e importes de la entrada', () => {
    expect(computeRowProfit(input())).toEqual({
      status: 'OK', taxCode: 'IVA_19', taxLabel: 'IVA 19%', taxRate: '19', priceIncludesTax: true, salePrice: '11900.00', saleBase: '10000.00', taxAmount: '1900.00',
      unitCost: '6000.00', valuedUnitCost: '6000.00', grossProfitUnit: '4000.00', marginPercent: '40.00', investment: '60000.00', potentialSale: '119000.00', potentialProfit: '40000.00'
    })
  })

  it('precio sin impuesto incluido: la base es el precio', () => {
    expect(computeRowProfit(input({ salePrice: '10000.00', tax: { kind: 'TAX', tax: { ...iva19.tax, included: false } } }))).toMatchObject({ saleBase: '10000.00', taxAmount: '1900.00', priceIncludesTax: false, marginPercent: '40.00' })
    expect(computeRowProfit(input({ salePrice: '10000.00', tax: { kind: 'NONE' } }))).toMatchObject({ saleBase: '10000.00', taxAmount: '0.00', taxCode: null, taxLabel: 'Sin impuesto', taxRate: null, status: 'OK' })
  })

  it('margen con dos decimales half-up', () => {
    // base 100.00, costo 66.67 → 33.33 %; costo 66.665 no existe (máximo dos decimales).
    expect(computeRowProfit(input({ salePrice: '100.00', unitCost: '66.67', tax: { kind: 'NONE' } }))).toMatchObject({ grossProfitUnit: '33.33', marginPercent: '33.33' })
    // 1/3 = 33.333… → 33.33 ; 2/3 = 66.666… → 66.67 ; 1/8 = 12.5 % exacto ; 0.125/… half-up: 1/800 = 0.125 % → 0.13
    expect(computeRowProfit(input({ salePrice: '3.00', unitCost: '2.00', tax: { kind: 'NONE' } }))).toMatchObject({ marginPercent: '33.33' })
    expect(computeRowProfit(input({ salePrice: '3.00', unitCost: '1.00', tax: { kind: 'NONE' } }))).toMatchObject({ marginPercent: '66.67' })
    expect(computeRowProfit(input({ salePrice: '8.00', unitCost: '7.99', tax: { kind: 'NONE' } }))).toMatchObject({ marginPercent: '0.13' })
  })

  it('estados LOSS, ZERO, BELOW_TARGET y OK', () => {
    expect(computeRowProfit(input({ unitCost: '10500.00' }))).toMatchObject({ status: 'LOSS', grossProfitUnit: '-500.00', marginPercent: '-5.00', potentialProfit: '-5000.00' })
    expect(computeRowProfit(input({ unitCost: '10000.00' }))).toMatchObject({ status: 'ZERO', grossProfitUnit: '0.00', marginPercent: '0.00' })
    expect(computeRowProfit(input({ targetMarginBps: 4001n }))).toMatchObject({ status: 'BELOW_TARGET' })
    expect(computeRowProfit(input({ targetMarginBps: 4000n }))).toMatchObject({ status: 'OK' })
  })

  it('sin costo, sin precio, base cero o impuesto indeterminado → UNKNOWN, nunca cero', () => {
    expect(computeRowProfit(input({ unitCost: null }))).toMatchObject({ status: 'UNKNOWN', unitCost: null, grossProfitUnit: null, marginPercent: null, investment: null, potentialProfit: null, saleBase: '10000.00', potentialSale: '119000.00' })
    expect(computeRowProfit(input({ salePrice: null }))).toMatchObject({ status: 'UNKNOWN', salePrice: null, saleBase: null, taxAmount: null, potentialSale: null, investment: '60000.00' })
    expect(computeRowProfit(input({ salePrice: '0.00' }))).toMatchObject({ status: 'UNKNOWN', marginPercent: null, grossProfitUnit: null })
    expect(computeRowProfit(input({ tax: { kind: 'UNKNOWN' } }))).toMatchObject({ status: 'UNKNOWN', saleBase: null, taxCode: null })
    // Impuesto fijo por unidad mayor que el precio: el motor no admite base negativa.
    expect(computeRowProfit(input({ salePrice: '50.00', tax: { kind: 'TAX', tax: { code: 'INC_BOLSA', kind: 'PER_UNIT', rate: 0, amountPerUnit: 73, included: true, deductible: false } } }))).toMatchObject({ status: 'UNKNOWN', saleBase: null })
  })

  it('costo valorizado: promedio ponderado con la capa valorada; si no, el costo de la fila', () => {
    // (10 × 6000 + 10 × 7000) / 20 = 6500 ; (3 × 100.00 + 1 × 100.01)/4 = 100.0025 → 100.00 ; (1×100.00 + 1×100.01)/2 = 100.005 → 100.01
    expect(computeRowProfit(input({ unitCost: '7000.00', layer: { qtyOnHand: 10, valueMinor: 6_000_000n } }))).toMatchObject({ valuedUnitCost: '6500.00', grossProfitUnit: '3000.00' })
    expect(computeRowProfit(input({ unitCost: '100.01', units: 1, layer: { qtyOnHand: 3, valueMinor: 30_000n } }))).toMatchObject({ valuedUnitCost: '100.00' })
    expect(computeRowProfit(input({ unitCost: '100.01', units: 1, layer: { qtyOnHand: 1, valueMinor: 10_000n } }))).toMatchObject({ valuedUnitCost: '100.01' })
    expect(computeRowProfit(input({ unitCost: '7000.00', layer: { qtyOnHand: 10, valueMinor: null } }))).toMatchObject({ valuedUnitCost: '7000.00' })
    expect(computeRowProfit(input({ unitCost: '7000.00', layer: { qtyOnHand: 0, valueMinor: 0n } }))).toMatchObject({ valuedUnitCost: '7000.00' })
    expect(computeRowProfit(input({ unitCost: null, layer: { qtyOnHand: 10, valueMinor: 6_000_000n } }))).toMatchObject({ valuedUnitCost: '6000.00', status: 'UNKNOWN' })
  })

  it('la fila existente usa su capa valorada y avisa la pérdida', () => {
    const result = run({ barcode: '0770100', unitCost: '12000', quantity: 10 }, { quantityMode: 'ADD' })

    expect(result.profit).toMatchObject({ status: 'LOSS', valuedUnitCost: '9000.00', investment: '120000.00', potentialSale: '119000.00', potentialProfit: '-20000.00' })
    expect(codes(result)).toEqual(['WARNING:COST_ABOVE_PRICE'])
    expect(result.state).toBe('READY')
  })
})

describe('resumen', () => {
  const facts = (raw: Partial<RawRow>, decisions: RowDecisions = {}, ctx: EvaluationContext = context()): SummaryFacts => {
    const result = run(raw, decisions, ctx)

    return { ...result, category: raw.category ?? null, supplier: raw.supplier ?? null, errorCount: result.issues.filter(issue => issue.level === 'ERROR').length, warningCount: result.issues.filter(issue => issue.level === 'WARNING').length }
  }

  it('suma inversión, valor potencial y margen ponderado por base de las unidades que entran', () => {
    const summary = summarizeImport([
      facts({ name: 'A', salePrice: '11900', unitCost: '6000', quantity: 10 }), // base 10000, utilidad 4000 × 10
      facts({ name: 'B', salePrice: '2380', unitCost: '1900', quantity: 100 }), // base 2000, utilidad 100 × 100
      facts({ name: 'C', salePrice: '5000', quantity: 3 }), // sin costo: espera decisión, no entra
      facts({ name: 'D', salePrice: '1190', unitCost: '1500', quantity: 1, category: 'Lácteos' }), // pérdida: base 1000, −500
      facts({ name: 'E', salePrice: 'x' }), // bloqueada
      facts({ name: 'F', salePrice: '100' }, { action: 'SKIP' })
    ], 2500n)

    expect(summary).toEqual({
      totalRows: 6, newRows: 6, existingRows: 0, duplicateRows: 0, ambiguousRows: 0, errorRows: 1, warningRows: 2, decisionRows: 2, skippedRows: 1,
      toCreate: 4, toUpdate: 0, unitsIn: 111, purchases: 0,
      unresolvedCategories: [{ name: 'Lácteos', rows: 1 }], unresolvedSuppliers: [],
      investment: '251500.00', potentialSale: '358190.00', potentialProfit: '49500.00',
      // (40000 + 10000 − 500) / (100000 + 200000 + 1000) = 49500 / 301000 = 16.445… %
      weightedMarginPercent: '16.45', lossRows: 1, unknownProfitRows: 1,
      taxDistribution: [{ taxCode: 'IVA_19', label: 'IVA 19%', rows: 4, saleBase: '301000.00', taxAmount: '57190.00' }],
      targetMarginPercent: '25.00',
      fileCategories: [{ name: 'Lácteos', rows: 1 }], fileSuppliers: [], categoriesToCreate: 0, supplierLinks: 0
    })
  })

  it('sin mercancía que entre, cada fila pesa una unidad; sin filas calculables el margen es null', () => {
    const catalogOnly = summarizeImport([facts({ name: 'A', salePrice: '11900', unitCost: '6000' }), facts({ name: 'B', salePrice: '2380', unitCost: '1900' })], null)

    // (4000 + 100) / (10000 + 2000) = 34.1666… %
    expect(catalogOnly).toMatchObject({ weightedMarginPercent: '34.17', investment: '0.00', potentialSale: '0.00', potentialProfit: '0.00', unitsIn: 0, targetMarginPercent: null })
    expect(summarizeImport([facts({ name: 'A', salePrice: '11900' })], null)).toMatchObject({ weightedMarginPercent: null, potentialProfit: null, unknownProfitRows: 1 })
    expect(summarizeImport([], null)).toMatchObject({ totalRows: 0, weightedMarginPercent: null, taxDistribution: [] })
  })

  it('lista los nombres del archivo sin distinguir mayúsculas ni tildes y cuenta categorías por crear', () => {
    const summary = summarizeImport([
      facts({ name: 'A', salePrice: '10', category: 'Lácteos' }, { createCategory: true }),
      facts({ name: 'B', salePrice: '10', category: 'LACTEOS' }, { createCategory: true }),
      facts({ name: 'C', salePrice: '10', category: 'Granos' }),
      facts({ name: 'D', salePrice: '10', category: 'Carnes' }, { createCategory: true, action: 'SKIP' })
    ], null)

    expect(summary).toMatchObject({
      fileCategories: [{ name: 'Lácteos', rows: 2 }, { name: 'Carnes', rows: 1 }, { name: 'Granos', rows: 1 }], categoriesToCreate: 1, unresolvedCategories: [], decisionRows: 0
    })
  })

  it('cuenta compras por documento y separa la distribución por impuesto', () => {
    const ctx = context({ canManageTax: true })
    const purchase = { salePrice: '11900', unitCost: '6000', quantity: 1, supplier: 'Andina' }
    const summary = summarizeImport([
      facts({ ...purchase, name: 'A' }, { stockMode: 'PURCHASE', documentKey: 'F-1' }, ctx),
      facts({ ...purchase, name: 'B', taxCode: 'IVA_5', salePrice: '10500' }, { stockMode: 'PURCHASE', documentKey: 'F-1' }, ctx),
      facts({ name: 'C', salePrice: '1000', unitCost: '500', quantity: 2 }, {}, context({ taxProfile: profile({ taxEnabled: false }) }))
    ], null)

    expect(summary).toMatchObject({ purchases: 1, unitsIn: 4, supplierLinks: 2, fileSuppliers: [{ name: 'Andina', rows: 2 }], fileCategories: [], categoriesToCreate: 0 })
    expect(summary.taxDistribution).toEqual([
      { taxCode: 'IVA_19', label: 'IVA 19%', rows: 1, saleBase: '10000.00', taxAmount: '1900.00' },
      { taxCode: 'IVA_5', label: 'IVA 5%', rows: 1, saleBase: '10000.00', taxAmount: '500.00' },
      { taxCode: null, label: 'Sin impuesto', rows: 1, saleBase: '2000.00', taxAmount: '0.00' }
    ])
  })
})
