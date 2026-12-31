import { resolveLineTax, TaxResolutionError } from '@modules/taxes/domain/resolve-line-tax'
import type { TaxProfile } from '@modules/taxes/domain/tax-profile'

import {
  ADJUST_REASON_MAX, type CatalogCategory, type CatalogProduct, type CatalogSupplier, CATEGORY_NAME_MAX, CATEGORY_NAME_MIN, type CostLayer, error,
  foldName, IMPORT_FIELDS, type ImportAction, type ImportDocument, type ImportField, type Issue, type MatchReason,
  type NormalizedRow, PURCHASE_DESTINATIONS, type RowDecisions, type RowEvaluation, type RowKind, type RowMatch, type StockMode, warning
} from './product-import'
import { computeRowProfit, type TaxTreatment } from './profitability'

export interface CatalogIndex {
  byId: Map<string, CatalogProduct>
  byBarcode: Map<string, CatalogProduct>
  bySku: Map<string, CatalogProduct>
  byName: Map<string, CatalogProduct[]>
  /** Clave `${supplierId}|${referencia plegada}`. */
  bySupplierSku: Map<string, CatalogProduct[]>
}

export const supplierSkuKey = (supplierId: string, supplierSku: string): string => `${supplierId}|${foldName(supplierSku)}`

const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key)

  if (list) { if (!list.includes(value)) list.push(value) } else map.set(key, [value])
}

export function buildCatalogIndex (products: readonly CatalogProduct[], supplierLinks: ReadonlyArray<{ supplierId: string, supplierSku: string, productId: string }> = []): CatalogIndex {
  const index: CatalogIndex = { byId: new Map(), byBarcode: new Map(), bySku: new Map(), byName: new Map(), bySupplierSku: new Map() }

  for (const product of products) {
    if (index.byId.has(product.id)) continue
    index.byId.set(product.id, product)
    if (product.barcode) index.byBarcode.set(product.barcode, product)
    if (product.sku) index.bySku.set(product.sku, product)
    pushTo(index.byName, foldName(product.name), product)
  }
  for (const link of supplierLinks) {
    const product = index.byId.get(link.productId)

    if (product) pushTo(index.bySupplierSku, supplierSkuKey(link.supplierId, link.supplierSku), product)
  }

  return index
}

export interface CategoryIndex { byId: Map<string, CatalogCategory>, byName: Map<string, CatalogCategory[]> }
export function buildCategoryIndex (categories: readonly CatalogCategory[]): CategoryIndex {
  const index: CategoryIndex = { byId: new Map(), byName: new Map() }

  for (const category of categories) {
    index.byId.set(category.id, category)
    pushTo(index.byName, foldName(category.name), category)
  }

  return index
}

export interface SupplierIndex { byId: Map<string, CatalogSupplier>, byKey: Map<string, CatalogSupplier[]> }
/** Un proveedor se reconoce por nombre, nombre comercial o número de documento. */
export function buildSupplierIndex (suppliers: readonly CatalogSupplier[]): SupplierIndex {
  const index: SupplierIndex = { byId: new Map(), byKey: new Map() }

  for (const supplier of suppliers) {
    index.byId.set(supplier.id, supplier)
    for (const key of new Set([foldName(supplier.name), foldName(supplier.tradeName), foldName(supplier.docNumber)])) {
      if (key !== '') pushTo(index.byKey, key, supplier)
    }
  }

  return index
}

/** `name`: primera fila con ese nombre y primera que lo trae sin código (null si todas tienen). */
export interface CodeIndex { barcode: Map<string, number>, sku: Map<string, number>, name: Map<string, { first: number, uncoded: number | null }> }
/** Primera fila del archivo (menor número) que trae cada código de barras, referencia o nombre. */
export function buildCodeIndex (rows: Iterable<{ rowNumber: number, barcode: string | null, sku: string | null, name?: string | null }>): CodeIndex {
  const index: CodeIndex = { barcode: new Map(), sku: new Map(), name: new Map() }
  const keep = (map: Map<string, number>, code: string | null, rowNumber: number): void => {
    if (code === null) return
    const first = map.get(code)

    if (first === undefined || rowNumber < first) map.set(code, rowNumber)
  }

  for (const row of rows) {
    keep(index.barcode, row.barcode, row.rowNumber)
    keep(index.sku, row.sku, row.rowNumber)
    const key = foldName(row.name)

    if (key === '') continue
    const seen = index.name.get(key)
    const uncoded = row.barcode === null && row.sku === null ? row.rowNumber : null

    index.name.set(key, {
      first: Math.min(seen?.first ?? row.rowNumber, row.rowNumber),
      uncoded: seen?.uncoded == null ? uncoded : uncoded === null ? seen.uncoded : Math.min(seen.uncoded, uncoded)
    })
  }

  return index
}

export interface EvaluationContext {
  /** Permiso para fijar la fiscalidad de un producto (mismo criterio que la configuración del comercio). */
  canManageTax: boolean
  at: Date
  taxProfile: TaxProfile
  targetMarginBps: bigint | null
  catalog: CatalogIndex
  categories: CategoryIndex
  suppliers: SupplierIndex
  documents: ReadonlyMap<string, ImportDocument>
  layers: ReadonlyMap<string, CostLayer>
  codes: CodeIndex
}

export interface RowInput {
  rowNumber: number
  row: NormalizedRow
  /** Incidencias de formato de `normalizeRow`. */
  formatIssues: readonly Issue[]
  decisions: RowDecisions
  /** Costo total de la compra según su factura (base + IVA no recuperable); null o ausente = aún no se conoce. */
  purchaseCostMinor?: bigint | null
}

const toMatch = (product: CatalogProduct, reason: MatchReason, exact: boolean): RowMatch =>
  ({ productId: product.id, name: product.name, sku: product.sku, barcode: product.barcode, reason, exact, stock: product.stock, salePrice: product.salePrice })
const fiscalKey = (category: CatalogCategory | null | undefined): string => `${category?.taxCode ?? ''}|${category?.activityCode ?? ''}`

/**
 * Incidencias que se resuelven en un paso posterior del asistente: proveedor y categoría elegidos (paso 3), factura de
 * compra e impuesto (paso 4). No bloquean la fila (BLOCKED impediría llegar al paso donde se corrigen): la dejan en espera
 * de decisión (NEEDS_DECISION), que `confirm` sigue exigiendo resolver u omitir antes de importar.
 */
export const DEFERRED_ISSUES: ReadonlySet<string> = new Set([
  'SUPPLIER_NOT_FOUND', 'SUPPLIER_INACTIVE', 'CATEGORY_NOT_FOUND', 'PURCHASE_DOCUMENT_REQUIRED', 'PURCHASE_DOCUMENT_UNKNOWN', 'PURCHASE_DOCUMENT_SUPPLIER', 'TAX_UNKNOWN',
  // Impuesto de compra: se completa en la revisión (paso de inventario e impuestos) antes de confirmar.
  'PURCHASE_TAX_REQUIRED', 'PURCHASE_TAX_UNKNOWN', 'COST_INCLUDES_TAX_INVALID'
])

/** Preguntas sobre un producto que ya existe; las responde el usuario en la revisión (paso 2). */
export const EXISTING_STOCK_DECISION = 'EXISTING_STOCK_DECISION'
export const EXISTING_PRICE_DECISION = 'EXISTING_PRICE_DECISION'

/** Campo del producto al que pertenece cada celda: sus errores de formato solo bloquean si ese campo se va a escribir. */
const FIELD_OF_CELL: Readonly<Record<string, ImportField>> = { name: 'NAME', salePrice: 'SALE_PRICE', taxCode: 'TAX' }

/**
 * Clasifica una fila contra el catálogo, aplica las decisiones (las del usuario o las de defecto) y calcula
 * incidencias, existencias resultantes y rentabilidad. Pura: no lee base de datos ni reloj.
 *
 * Decisiones por defecto: NEW → CREATE; EXISTING → UPDATE sin campos; si el archivo trae otro precio, o cantidad para un
 * producto con existencias, espera decisión (sumar o reemplazar, cambiar o conservar el precio);
 * AMBIGUOUS → espera decisión (nunca fusiona ni crea sola); cantidad ADD; con cantidad > 0, entrada OPENING si
 * hay costo y, si no, espera decisión; el proveedor se vincula por defecto solo en productos nuevos.
 * La decisión del usuario reclasifica: elegir un producto → EXISTING; «es un producto nuevo» (CREATE) → NEW, salvo
 * que el código de barras o la referencia ya existan (error: no se crea un duplicado de código).
 * Cantidad SET menor que las existencias → ADJUST, en espera del motivo; mayor → entrada por la diferencia.
 */
export function evaluateRow (input: RowInput, context: EvaluationContext): RowEvaluation {
  const { row, decisions, rowNumber } = input
  const issues: Issue[] = []
  let pending = false
  // Proveedor.
  let supplier: CatalogSupplier | null = null
  let unresolvedSupplier: string | null = null
  let supplierIssue: 'NONE' | 'MISSING' | 'UNKNOWN' = 'NONE'

  if (decisions.supplierId) {
    const chosen = context.suppliers.byId.get(decisions.supplierId)

    if (!chosen) issues.push(error('SUPPLIER_NOT_FOUND', 'supplier', 'El proveedor elegido ya no existe. Elige otro.'))
    else if (!chosen.active) issues.push(error('SUPPLIER_INACTIVE', 'supplier', `El proveedor «${chosen.name}» está archivado. Reactívalo o elige otro.`))
    else supplier = chosen
    if (!supplier) supplierIssue = 'UNKNOWN'
  } else if (row.supplier !== null) {
    const found = (context.suppliers.byKey.get(foldName(row.supplier)) ?? []).filter(candidate => candidate.active)

    if (found.length === 1) supplier = found[0]
    else { unresolvedSupplier = row.supplier; supplierIssue = 'UNKNOWN' }
  } else supplierIssue = 'MISSING'

  // Coincidencias con el catálogo.
  const byBarcode = row.barcode !== null ? context.catalog.byBarcode.get(row.barcode) : undefined
  const bySku = row.sku !== null ? context.catalog.bySku.get(row.sku) : undefined
  const matches: RowMatch[] = []

  if (byBarcode) matches.push(toMatch(byBarcode, 'BARCODE', true))
  if (bySku && bySku.id !== byBarcode?.id) matches.push(toMatch(bySku, 'SKU', true))
  const exact = matches.length
  const candidate = (product: CatalogProduct, reason: MatchReason): void => {
    if (!matches.some(match => match.productId === product.id)) matches.push(toMatch(product, reason, false))
  }

  if (supplier && row.supplierSku !== null) {
    for (const product of context.catalog.bySupplierSku.get(supplierSkuKey(supplier.id, row.supplierSku)) ?? []) candidate(product, 'SUPPLIER_SKU')
  }
  if (row.name !== null) for (const product of context.catalog.byName.get(foldName(row.name)) ?? []) candidate(product, 'NAME')
  const candidates = matches.length - exact
  const duplicateOf = [
    row.barcode !== null ? { field: 'barcode', first: context.codes.barcode.get(row.barcode) } : null,
    row.sku !== null ? { field: 'sku', first: context.codes.sku.get(row.sku) } : null
  ].find(entry => entry !== null && entry.first !== undefined && entry.first < rowNumber) ?? null
  let kind: RowKind = 'NEW'

  if (duplicateOf) kind = 'DUPLICATE_IN_FILE'
  else if (exact === 1) kind = 'EXISTING'
  else if (exact === 2 || candidates > 0) kind = 'AMBIGUOUS'

  // Producto destino: el que eligió el usuario o el único que el código identifica.
  let target: CatalogProduct | null = exact === 1 ? context.catalog.byId.get(matches[0].productId) ?? null : null

  if (decisions.matchProductId) {
    const chosen = context.catalog.byId.get(decisions.matchProductId)

    if (!chosen) {
      issues.push(error('MATCH_NOT_FOUND', null, 'El producto elegido ya no existe en el catálogo. Elige otro.'))
    } else {
      const other = matches.find(match => match.exact && match.productId !== chosen.id)

      if (other) issues.push(error('MATCH_CONFLICT', other.reason === 'BARCODE' ? 'barcode' : 'sku', `El código de esta fila pertenece a otro producto: «${other.name}». Corrige el código o elige ese producto.`))
      candidate(chosen, 'MANUAL')
      target = chosen
      if (!other && !duplicateOf) kind = 'EXISTING'
    }
  } else if (decisions.action === 'CREATE' && exact === 0 && !duplicateOf) kind = 'NEW'

  const skipped: RowEvaluation = {
    kind, state: 'SKIPPED', action: 'SKIP', stockMode: 'NONE', quantityMode: decisions.quantityMode ?? 'ADD', updateFields: [],
    matchProductId: target?.id ?? null, matches, categoryId: null, createCategory: false, supplierId: supplier?.id ?? null, linkSupplier: false,
    documentKey: null, adjustReason: null, currentStock: target?.stock ?? null, resultingStock: target?.stock ?? null, unitsIn: 0, issues: [], profit: null,
    unresolvedCategory: null, unresolvedSupplier: null
  }

  if (decisions.action === 'SKIP') return skipped

  let action: ImportAction

  if (duplicateOf) {
    issues.push(error('DUPLICATE_IN_FILE', duplicateOf.field, `Este código ya aparece en la fila ${duplicateOf.first} del archivo. Deja una sola fila, corrige el código u omite esta.`))
    action = target ? 'UPDATE' : 'CREATE'
  } else if (target) {
    action = 'UPDATE'
    if (decisions.action === 'CREATE') issues.push(error('CODE_TAKEN', null, `Ya existe un producto con este código: «${target.name}». No se puede crear otro igual; actualízalo u omite la fila.`))
  } else if (exact === 2) {
    action = 'SKIP'
    if (decisions.action === 'CREATE') issues.push(error('CODE_TAKEN', null, 'El código de barras y la referencia ya pertenecen a productos del catálogo. No se puede crear otro igual.'))
    else {
      pending = true
      issues.push(warning('AMBIGUOUS_MATCH', null, 'El código de barras y la referencia apuntan a dos productos distintos. Elige cuál actualizar u omite la fila.'))
    }
  } else if (decisions.action === 'UPDATE') {
    action = 'UPDATE'
    issues.push(error('MATCH_REQUIRED', null, 'Elige el producto del catálogo que quieres actualizar.'))
  } else if (candidates > 0 && decisions.action !== 'CREATE') {
    action = 'SKIP'
    pending = true
    issues.push(warning('AMBIGUOUS_MATCH', null, 'Ya hay productos parecidos en el catálogo. Elige si es uno de ellos o si es un producto nuevo.'))
  } else action = 'CREATE'

  const inactive = target && target.state !== 1 ? target : (!target ? matches.map(match => context.catalog.byId.get(match.productId)).find(product => product && product.state !== 1) : null)

  if (inactive) issues.push(warning('MATCH_INACTIVE', null, `«${inactive.name}» está ${inactive.state === -1 ? 'archivado' : 'inactivo'} en tu catálogo.`))

  const creating = action === 'CREATE'
  const updating = action === 'UPDATE' && target !== null
  const updateFields = updating ? IMPORT_FIELDS.filter(field => (decisions.updateFields ?? []).includes(field)) : []
  const writes = (field: ImportField): boolean => creating || updateFields.includes(field)
  const active = creating || updating
  // Mismo nombre en otra fila y alguna sin código: se crearían dos productos iguales. Con códigos distintos son variantes.
  const repeatedName = creating && row.name !== null ? context.codes.name.get(foldName(row.name)) : undefined

  if (repeatedName && repeatedName.first < rowNumber && ((row.barcode === null && row.sku === null) || (repeatedName.uncoded !== null && repeatedName.uncoded < rowNumber))) {
    issues.push(warning('DUPLICATE_NAME_IN_FILE', 'name', `«${row.name}» también está en la fila ${repeatedName.first} y se crearían dos productos con el mismo nombre. Si es el mismo, omite una de las dos filas.`))
  }

  // Los errores de formato de una celda que no se va a escribir no bloquean la fila.
  for (const issue of input.formatIssues) {
    const field = issue.field === null ? undefined : FIELD_OF_CELL[issue.field]

    if (field === undefined || writes(field) || !active) issues.push(issue)
  }
  const formatFailed = (cell: string): boolean => input.formatIssues.some(issue => issue.field === cell)

  // Precio.
  if (active && row.salePrice === null && !formatFailed('salePrice')) {
    if (creating) issues.push(warning('PRICE_MISSING', 'salePrice', 'Sin precio de venta: el producto se creará sin precio y no se puede calcular su ganancia.'))
    else if (updateFields.includes('SALE_PRICE')) issues.push(error('PRICE_REQUIRED', 'salePrice', 'Pediste actualizar el precio, pero la fila no trae precio de venta.'))
  }
  const salePrice = writes('SALE_PRICE') ? row.salePrice : target?.salePrice ?? null

  // Nunca se descarta en silencio un precio distinto: el usuario decide si lo cambia o conserva el del catálogo.
  if (updating && target && decisions.updateFields == null && decisions.action !== 'CREATE' && row.salePrice !== null && row.salePrice !== target.salePrice) {
    pending = true
    issues.push(warning(EXISTING_PRICE_DECISION, null, target.salePrice === null ? 'El producto no tiene precio y el archivo trae uno. Elige si quieres usarlo.' : 'El precio del archivo es distinto al de tu catálogo. Elige si lo cambias o conservas el actual.'))
  }

  // Código de barras de un producto existente.
  if (updateFields.includes('BARCODE') && target) {
    if (row.barcode === null) { if (!formatFailed('barcode')) issues.push(error('BARCODE_REQUIRED', 'barcode', 'Pediste actualizar el código de barras, pero la fila no lo trae.')) } else if (byBarcode && byBarcode.id !== target.id) issues.push(error('BARCODE_TAKEN', 'barcode', `El código de barras ya lo usa otro producto: «${byBarcode.name}».`))
  }

  // Categoría.
  let category: CatalogCategory | null = null
  let createCategory = false
  let unresolvedCategory: string | null = null

  if (active && writes('CATEGORY')) {
    const sameName = row.category !== null ? context.categories.byName.get(foldName(row.category)) ?? [] : []

    if (decisions.categoryId) {
      category = context.categories.byId.get(decisions.categoryId) ?? null
      if (!category) issues.push(error('CATEGORY_NOT_FOUND', 'category', 'La categoría elegida ya no existe. Elige otra.'))
    } else if (sameName.length === 1) category = sameName[0]
    else if (sameName.length > 1) {
      pending = true
      unresolvedCategory = row.category
      issues.push(warning('CATEGORY_AMBIGUOUS', 'category', `Hay varias categorías llamadas «${row.category}». Elige cuál usar.`))
    } else if (decisions.createCategory) {
      if (row.category === null) issues.push(error('CATEGORY_NAME_REQUIRED', 'category', 'Para crear la categoría escribe su nombre en la fila.'))
      else if (row.category.length < CATEGORY_NAME_MIN || row.category.length > CATEGORY_NAME_MAX) issues.push(error('CATEGORY_NAME_INVALID', 'category', `El nombre de la categoría debe tener entre ${CATEGORY_NAME_MIN} y ${CATEGORY_NAME_MAX} caracteres.`))
      else createCategory = true
    } else if (row.category !== null) {
      pending = true
      unresolvedCategory = row.category
      issues.push(warning('CATEGORY_UNRESOLVED', 'category', `La categoría «${row.category}» no existe. Elige una de las tuyas o crea esta.`))
    } else if (updating) {
      pending = true
      issues.push(warning('CATEGORY_REQUIRED', 'category', 'Pediste actualizar la categoría, pero la fila no la trae. Elige una categoría.'))
    }
  }
  const saleCategory = writes('CATEGORY') ? category : (target?.categoryId ? context.categories.byId.get(target.categoryId) ?? null : null)
  // Impuesto: fijarlo (o cambiarlo moviendo de categoría) exige el permiso fiscal; solo bloquea esta fila.
  const NO_TAX_PERMISSION = 'No tienes permiso para definir impuestos. Deja el impuesto vacío para usar el de la categoría o el del comercio, o pide al propietario que haga esta importación.'

  if (active && writes('TAX')) {
    if (row.taxCode !== null && !context.canManageTax) issues.push(error('TAX_PERMISSION', 'taxCode', NO_TAX_PERMISSION))
    else if (row.taxCode === null && updateFields.includes('TAX') && !formatFailed('taxCode')) issues.push(error('TAX_REQUIRED', 'taxCode', 'Pediste actualizar el impuesto, pero la fila no lo trae.'))
  }
  if (target && updateFields.includes('CATEGORY') && category && !context.canManageTax && context.taxProfile.taxEnabled &&
    !target.taxCode && target.categoryId !== category.id && fiscalKey(context.categories.byId.get(target.categoryId ?? '')) !== fiscalKey(category)) {
    issues.push(error('TAX_PERMISSION', 'category', 'Mover el producto a esta categoría cambia su impuesto y no tienes permiso para eso. Pide al propietario que haga el cambio.'))
  }
  let tax: TaxTreatment

  try {
    const resolved = resolveLineTax({
      product: { taxCode: writes('TAX') ? row.taxCode : target?.taxCode ?? null, priceIncludesTax: target?.priceIncludesTax ?? null },
      category: saleCategory ? { taxCode: saleCategory.taxCode, activityCode: saleCategory.activityCode } : null,
      store: context.taxProfile,
      at: context.at
    })

    tax = resolved ? { kind: 'TAX', tax: resolved } : { kind: 'NONE' }
  } catch (caught) {
    if (!(caught instanceof TaxResolutionError)) throw caught
    tax = { kind: 'UNKNOWN' }
  }

  // Existencias.
  const quantityMode = decisions.quantityMode ?? 'ADD'
  const currentStock = target ? target.stock : null
  const onHand = currentStock ?? 0
  const explicit: StockMode | null = decisions.stockMode ?? null
  const delta = row.quantity === null ? 0 : (quantityMode === 'SET' ? row.quantity - onHand : row.quantity)
  // `as`: el modo también se asigna dentro de `adjust()` y el análisis de flujo no lo ve.
  let stockMode = 'NONE' as StockMode
  let unitsIn = 0
  let resultingStock: number | null = active ? onHand : currentStock
  let documentKey: string | null = null
  // Sumar o reemplazar cambia el inventario y su valor: con existencias previas no se supone ninguna de las dos.
  const stockUndecided = updating && decisions.action !== 'CREATE' && explicit === null && decisions.quantityMode == null && onHand !== 0 && row.quantity !== null && row.quantity > 0
  const adjustReason = (decisions.adjustReason ?? '').trim() || null
  const adjust = (): void => {
    stockMode = 'ADJUST'
    resultingStock = row.quantity
    if (adjustReason === null) {
      pending = true
      issues.push(warning('ADJUST_REASON_REQUIRED', 'quantity', `Las existencias bajarán de ${onHand} a ${row.quantity}. Escribe el motivo del ajuste.`))
    } else if (adjustReason.length > ADJUST_REASON_MAX) issues.push(error('ADJUST_REASON_TOO_LONG', 'quantity', `El motivo del ajuste no puede tener más de ${ADJUST_REASON_MAX} caracteres.`))
  }

  if (stockUndecided) {
    pending = true
    issues.push(warning(EXISTING_STOCK_DECISION, null, `Tienes ${onHand} en existencia y el archivo trae ${row.quantity}. Elige si se suman o si ${row.quantity} es el total.`))
  } else if (active && explicit === 'ADJUST') {
    if (!updating) issues.push(error('STOCK_ADJUST_INVALID', 'quantity', 'Ajustar existencias solo aplica a productos que ya están en tu catálogo.'))
    else if (row.quantity === null) issues.push(error('QUANTITY_REQUIRED', 'quantity', 'Indica la cantidad que debe quedar.'))
    else if (quantityMode !== 'SET') issues.push(error('STOCK_ADJUST_INVALID', 'quantity', 'Para ajustar existencias indica que la cantidad es el total que debe quedar.'))
    else if (delta >= 0) issues.push(error('STOCK_ADJUST_INVALID', 'quantity', 'Ajustar solo sirve para bajar existencias. Para subirlas registra una entrada.'))
    else adjust()
  } else if (updating && explicit === 'OPENING' && quantityMode === 'SET' && row.quantity !== null && delta === 0) {
    // El total del archivo ya es lo que hay: no entra nada y no es un error.
  } else if (active && (explicit === 'OPENING' || explicit === 'PURCHASE')) {
    if (delta < 0) issues.push(error('STOCK_DECREASE_INVALID', 'quantity', `La cantidad (${row.quantity}) es menor que las existencias actuales (${onHand}). Una entrada no puede bajarlas: elige «Ajustar existencias».`))
    else if (delta === 0) issues.push(error('QUANTITY_REQUIRED', 'quantity', 'Indica una cantidad mayor que cero para ingresar existencias.'))
    else { stockMode = explicit; unitsIn = delta; resultingStock = onHand + delta }
  } else if (active && explicit === null && delta < 0) {
    // Solo ocurre con cantidad SET en un producto existente: el total indicado es menor que lo que hay.
    adjust()
  } else if (active && explicit === null && delta > 0) {
    if (row.unitCost !== null) { stockMode = 'OPENING'; unitsIn = delta; resultingStock = onHand + delta } else if (!formatFailed('unitCost')) {
      pending = true
      issues.push(warning('COST_REQUIRED', 'unitCost', `Para ingresar ${delta} unidades indica cuánto te costó cada una, regístralas como compra o elige no ingresar existencias.`))
    }
  }
  if (stockMode === 'OPENING' || stockMode === 'PURCHASE') {
    if (row.unitCost === null) { if (!formatFailed('unitCost')) issues.push(error('COST_REQUIRED', 'unitCost', 'Falta el costo unitario para registrar la entrada de existencias.')) } else if (/^0+\.00$/.test(row.unitCost)) issues.push(warning('COST_ZERO', 'unitCost', 'El costo es cero: las existencias entrarían sin valor.'))
  }
  if (stockMode === 'PURCHASE') {
    documentKey = (decisions.documentKey ?? '').trim() || null
    const document = documentKey === null ? undefined : context.documents.get(documentKey)

    if (documentKey === null) issues.push(error('PURCHASE_DOCUMENT_REQUIRED', null, 'Indica a qué factura del proveedor pertenece esta compra.'))
    else if (!document) issues.push(error('PURCHASE_DOCUMENT_UNKNOWN', null, `Faltan los datos de la factura «${documentKey}».`))
    else if (supplier && document.supplierId !== supplier.id) issues.push(error('PURCHASE_DOCUMENT_SUPPLIER', null, `La factura «${documentKey}» es de otro proveedor.`))
    // D-01: el impuesto de la factura se declara; nunca se supone cero ni se toma el de venta.
    if (row.purchaseTaxCode === null && !formatFailed('purchaseTaxCode')) {
      issues.push(error('PURCHASE_TAX_REQUIRED', 'purchaseTaxCode', 'Indica el impuesto de compra de esta línea de la factura (por ejemplo IVA 19%, IVA 5% o Excluido de IVA).'))
    }
    const destination = decisions.purchaseDestination ?? null

    if (destination !== null && !PURCHASE_DESTINATIONS.includes(destination)) issues.push(error('PURCHASE_DESTINATION_INVALID', null, 'La destinación de la compra no es válida.'))
  }

  // Proveedor: solo hace falta para una compra o para vincularlo. Sin resolver, la fila espera la decisión (no se bloquea).
  const supplierNeeded = active && (stockMode === 'PURCHASE' || explicit === 'PURCHASE' || decisions.linkSupplier === true)

  if (active && supplierIssue !== 'NONE' && !decisions.supplierId) {
    if (supplierNeeded) {
      pending = true
      issues.push(warning('SUPPLIER_UNRESOLVED', 'supplier', unresolvedSupplier === null ? 'Indica el proveedor de esta fila.' : `El proveedor «${unresolvedSupplier}» no está registrado o no es único. Elige uno de tus proveedores.`))
    } else if (unresolvedSupplier !== null) issues.push(warning('SUPPLIER_UNRESOLVED', 'supplier', `El proveedor «${unresolvedSupplier}» no está registrado: la fila se importa sin proveedor. Elige uno de los tuyos si quieres vincularlo.`))
  }
  const linkSupplier = active && supplier !== null && (decisions.linkSupplier ?? creating)

  // Lo que se resuelve en un paso posterior no bloquea la fila: la deja en espera de decisión (ver DEFERRED_ISSUES).
  for (const [index, issue] of issues.entries()) {
    if (issue.level === 'ERROR' && DEFERRED_ISSUES.has(issue.code)) {
      issues[index] = { ...issue, level: 'WARNING' }
      pending = true
    }
  }

  // Importes de la fila: por las unidades que trae para ingresar (la cantidad en ADD, la diferencia en SET), también
  // mientras la entrada espera decisión; cero si se decidió no ingresar o es un ajuste a la baja.
  const rowUnits = active && explicit !== 'NONE' && stockMode !== 'ADJUST' && delta > 0 ? delta : 0
  const profit = active
    ? computeRowProfit({ salePrice, unitCost: row.unitCost, purchaseCostMinor: stockMode === 'PURCHASE' ? input.purchaseCostMinor : null, units: rowUnits, tax, layer: target ? context.layers.get(target.id) ?? null : null, targetMarginBps: context.targetMarginBps })
    : null

  if (profit?.status === 'LOSS') issues.push(warning('COST_ABOVE_PRICE', 'unitCost', 'El costo es mayor que el precio de venta sin impuestos: cada unidad se vendería con pérdida.'))
  if (updating && !pending && updateFields.length === 0 && stockMode === 'NONE' && !linkSupplier && !issues.some(issue => issue.level === 'ERROR')) {
    issues.push(warning('NO_CHANGES', null, 'Esta fila no cambia nada del producto ni de sus existencias.'))
  }

  const blocked = issues.some(issue => issue.level === 'ERROR')

  return {
    kind,
    state: blocked ? 'BLOCKED' : pending ? 'NEEDS_DECISION' : 'READY',
    action,
    stockMode,
    quantityMode,
    updateFields,
    matchProductId: target?.id ?? null,
    matches,
    categoryId: category?.id ?? null,
    createCategory,
    supplierId: supplier?.id ?? null,
    linkSupplier,
    documentKey,
    adjustReason: stockMode === 'ADJUST' ? adjustReason : null,
    currentStock,
    resultingStock,
    unitsIn,
    issues,
    profit,
    unresolvedCategory,
    unresolvedSupplier: active ? unresolvedSupplier : null
  }
}
