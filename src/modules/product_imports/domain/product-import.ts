/**
 * Importación masiva de productos: tipos y límites del dominio. Puro: sin Sequelize ni GraphQL.
 * El trabajo (job) es un borrador; nada de lo que se calcula aquí escribe en el catálogo.
 */

export class ProductImportError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'ProductImportError'
  }
}

export const importFail = (code: string, message: string): never => { throw new ProductImportError(code, message) }

export const MAX_ROWS_PER_APPEND = 500
export const MAX_ROWS_PER_JOB = 20_000
export const MAX_PATCHES_PER_CALL = 500
export const MAX_PAGE_SIZE = 200
export const MAX_QUANTITY = 1_000_000
export const NAME_MAX = 255
export const BARCODE_MAX = 50
export const SKU_MAX = 100
export const SUPPLIER_SKU_MAX = 60
export const ADJUST_REASON_MAX = 500
/** El cliente arma la clave de factura como `proveedor:PREFIJO+NÚMERO`. */
export const DOCUMENT_KEY_MAX = 120
/** Igual que `CreateProductCategoryUseCase`: nombre de categoría entre 2 y 120 caracteres. */
export const CATEGORY_NAME_MIN = 2
export const CATEGORY_NAME_MAX = 120
/** Tope del precio del producto (`validate.max` de ProPrice), en centavos. */
export const MONEY_MAX_MINOR = 99_999_999_999_999n
/** Texto crudo que se conserva por celda; por encima de cualquier límite de campo, para que la incidencia siga saliendo. */
export const RAW_CELL_MAX = 300

export const JOB_STATUSES = ['PENDING', 'VALIDATING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'CANCELLED', 'FAILED'] as const
export type JobStatus = typeof JOB_STATUSES[number]

export const ROW_KINDS = ['NEW', 'EXISTING', 'DUPLICATE_IN_FILE', 'AMBIGUOUS'] as const
export type RowKind = typeof ROW_KINDS[number]

export const ROW_STATES = ['READY', 'BLOCKED', 'NEEDS_DECISION', 'SKIPPED', 'PROCESSING', 'DONE', 'FAILED'] as const
export type RowState = typeof ROW_STATES[number]

export const ACTIONS = ['CREATE', 'UPDATE', 'SKIP'] as const
export type ImportAction = typeof ACTIONS[number]

export const STOCK_MODES = ['NONE', 'OPENING', 'PURCHASE', 'ADJUST'] as const
export type StockMode = typeof STOCK_MODES[number]

export const QUANTITY_MODES = ['ADD', 'SET'] as const
export type QuantityMode = typeof QUANTITY_MODES[number]

export const IMPORT_FIELDS = ['NAME', 'SALE_PRICE', 'CATEGORY', 'TAX', 'BARCODE'] as const
export type ImportField = typeof IMPORT_FIELDS[number]

export type IssueLevel = 'ERROR' | 'WARNING'
export interface Issue {
  level: IssueLevel
  code: string
  field: string | null
  message: string
}

export type ProfitStatus = 'LOSS' | 'ZERO' | 'BELOW_TARGET' | 'OK' | 'UNKNOWN'

/** Celdas tal como llegaron del archivo (texto), sin interpretar. */
export interface RawRow {
  /** Texto original de una cantidad que no es un número entero («2,5»); null si la cantidad es válida o está vacía. */
  quantityText?: string | null
  name: string | null
  barcode: string | null
  sku: string | null
  category: string | null
  salePrice: string | null
  unitCost: string | null
  quantity: number | null
  supplier: string | null
  supplierSku: string | null
  taxCode: string | null
  /** Impuesto de la factura de compra («IVA 19%», «IVA_5», «Excluido de IVA»). Independiente del impuesto de venta. */
  purchaseTaxCode: string | null
  /** «Sí»/«No»: el costo unitario del archivo ya incluye el impuesto de compra. */
  costIncludesTax: string | null
  /** «Preparado» / «Comprado». Opcional: no se pregunta ni bloquea la fila. */
  supplyType?: string | null
}

export const RAW_TEXT_FIELDS = ['name', 'barcode', 'sku', 'category', 'salePrice', 'unitCost', 'supplier', 'supplierSku', 'taxCode', 'purchaseTaxCode', 'costIncludesTax', 'supplyType'] as const
export type RawTextField = typeof RAW_TEXT_FIELDS[number]

/** Fila interpretada. Montos como decimal canónico con dos decimales ("1250.50"); ausente = null, nunca 0. */
export interface NormalizedRow {
  name: string | null
  barcode: string | null
  sku: string | null
  category: string | null
  salePrice: string | null
  unitCost: string | null
  quantity: number | null
  supplier: string | null
  supplierSku: string | null
  taxCode: string | null
  /**
   * Impuesto de compra de la línea de factura (código del catálogo). null = NO declarado (una compra no se registra
   * así); un tratamiento sin IVA se declara con un código explícito (IVA_EXCLUIDO, IVA_EXENTO, NO_GRAVADO).
   */
  purchaseTaxCode: string | null
  /** true: `unitCost` incluye el impuesto de compra; false/null: `unitCost` es antes de impuesto (convención de la plantilla). */
  costIncludesTax: boolean | null
}

/** Decisiones explícitas del usuario; null/ausente = se aplica la decisión por defecto. */
export interface RowDecisions {
  action?: ImportAction | null
  stockMode?: StockMode | null
  quantityMode?: QuantityMode | null
  updateFields?: ImportField[] | null
  matchProductId?: string | null
  categoryId?: string | null
  createCategory?: boolean | null
  supplierId?: string | null
  linkSupplier?: boolean | null
  documentKey?: string | null
  /** Motivo para bajar existencias (stockMode ADJUST). */
  adjustReason?: string | null
  /** Destinación de la línea de compra (TAXED | EXEMPT | EXCLUDED), la misma de la factura manual. */
  purchaseDestination?: PurchaseDestination | null
}

export const PURCHASE_DESTINATIONS = ['TAXED', 'EXEMPT', 'EXCLUDED'] as const
export type PurchaseDestination = typeof PURCHASE_DESTINATIONS[number]

export const DECISION_KEYS = ['action', 'stockMode', 'quantityMode', 'updateFields', 'matchProductId', 'categoryId', 'createCategory', 'supplierId', 'linkSupplier', 'documentKey', 'adjustReason', 'purchaseDestination'] as const
export type DecisionKey = typeof DECISION_KEYS[number]
/** Campos que un patch puede dejar vacíos con `clearFields`. */
export const CLEARABLE_FIELDS = ['name', 'barcode', 'sku', 'category', 'salePrice', 'unitCost', 'quantity', 'supplier', 'supplierSku', 'taxCode', 'purchaseTaxCode', 'costIncludesTax', 'matchProductId', 'categoryId', 'supplierId', 'documentKey', 'adjustReason', 'purchaseDestination'] as const

export interface CatalogProduct {
  id: string
  name: string
  sku: string | null
  barcode: string | null
  /** 1 activo, 0 inactivo, -1 archivado. */
  state: number
  stock: number
  /** Precio de catálogo canónico; null si el producto no tiene precio. */
  salePrice: string | null
  categoryId: string | null
  taxCode: string | null
  priceIncludesTax: boolean | null
}

export type MatchReason = 'BARCODE' | 'SKU' | 'SUPPLIER_SKU' | 'NAME' | 'MANUAL'
export interface RowMatch {
  productId: string
  name: string
  sku: string | null
  barcode: string | null
  reason: MatchReason
  exact: boolean
  stock: number
  salePrice: string | null
}

export interface CatalogCategory {
  id: string
  name: string
  taxCode: string | null
  activityCode: string | null
}

export interface CatalogSupplier {
  id: string
  name: string
  tradeName: string | null
  docNumber: string
  active: boolean
}

/** Capa de costo vigente del producto: unidades y valor en centavos (null = existencias sin valorar). */
export interface CostLayer {
  qtyOnHand: number
  valueMinor: bigint | null
}

export interface ImportDocument {
  key: string
  supplierId: string
  docKind: string
  docPrefix: string | null
  docNumber: string
  issueDate: string
  dueDate: string | null
}

export interface RowProfit {
  status: ProfitStatus
  taxCode: string | null
  taxLabel: string | null
  taxRate: string | null
  priceIncludesTax: boolean | null
  salePrice: string | null
  saleBase: string | null
  taxAmount: string | null
  unitCost: string | null
  valuedUnitCost: string | null
  grossProfitUnit: string | null
  marginPercent: string | null
  investment: string | null
  potentialSale: string | null
  potentialProfit: string | null
}

/** Resultado de evaluar una fila: lo que se persiste y lo que ve el usuario. */
export interface RowEvaluation {
  kind: RowKind
  state: RowState
  action: ImportAction
  stockMode: StockMode
  quantityMode: QuantityMode
  updateFields: ImportField[]
  matchProductId: string | null
  matches: RowMatch[]
  categoryId: string | null
  createCategory: boolean
  supplierId: string | null
  linkSupplier: boolean
  documentKey: string | null
  adjustReason: string | null
  currentStock: number | null
  resultingStock: number | null
  /** Unidades que entran al inventario (0 si la fila no ingresa mercancía). */
  unitsIn: number
  issues: Issue[]
  profit: RowProfit | null
  /** Nombre de categoría/proveedor del archivo que quedó sin resolver (para el resumen). */
  unresolvedCategory: string | null
  unresolvedSupplier: string | null
}

export const error = (code: string, field: string | null, message: string): Issue => ({ level: 'ERROR', code, field, message })
export const warning = (code: string, field: string | null, message: string): Issue => ({ level: 'WARNING', code, field, message })

/**
 * Nombre plegado para comparar sin distinguir mayúsculas, tildes ni espacios repetidos. La ñ no equivale a la n
 * (misma regla que la búsqueda de productos de compras: `foldName` del repositorio de órdenes de compra).
 */
const NAME_FOLDS: ReadonlyArray<readonly [string, string]> = [['á', 'a'], ['é', 'e'], ['í', 'i'], ['ó', 'o'], ['ú', 'u'], ['ü', 'u']]

export const foldName = (text: string | null | undefined): string =>
  NAME_FOLDS.reduce((value, [from, to]) => value.split(from).join(to), String(text ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim())

/** Lo que el actor puede hacer al procesar; se calcula al confirmar con las políticas de las operaciones equivalentes. */
export interface ImportCapabilities {
  createProducts: boolean
  updateProducts: boolean
  createCategories: boolean
  linkSuppliers: boolean
  openInventory: boolean
  registerPurchases: boolean
  adjustInventory: boolean
  /** Bajar existencias por debajo de lo comprometido en mesas abiertas. */
  approveInventory: boolean
  manageTax: boolean
}
export type ImportCapability = keyof ImportCapabilities

export const CAPABILITY_LABELS: Readonly<Record<ImportCapability, string>> = {
  createProducts: 'crear productos',
  updateProducts: 'editar productos',
  createCategories: 'crear categorías',
  linkSuppliers: 'vincular productos con proveedores',
  openInventory: 'registrar inventario inicial valorado',
  registerPurchases: 'registrar compras a proveedores',
  adjustInventory: 'ajustar existencias',
  approveInventory: 'autorizar ajustes de existencias',
  manageTax: 'definir impuestos de productos'
}

/** Quién confirmó el trabajo y con qué capacidades se procesa. */
export interface ImportJobContext {
  actorId: string
  actorName: string | null
  capabilities: ImportCapabilities
}

/** Lo que una fila produjo realmente al procesarse. */
export interface RowResult {
  created: boolean
  updated: boolean
  categoryCreated: boolean
  supplierLinked: boolean
  unitsIn: number
  /** Valor del inventario incorporado, en centavos. */
  inventoryValueMinor: string
  stockMovements: number
  journalEntries: number
  /** Clave de la factura con la que entró la mercancía (compras). */
  purchaseDocument: string | null
}

/** Capacidades que exige procesar una fila lista. `approveInventory` no se exige: se evalúa al ajustar. */
export function requiredCapabilities (row: Pick<NormalizedRow, 'taxCode'>, evaluation: Pick<RowEvaluation, 'action' | 'updateFields' | 'createCategory' | 'linkSupplier' | 'stockMode'>): ImportCapability[] {
  const needs: ImportCapability[] = []

  if (evaluation.action === 'CREATE') {
    needs.push('createProducts')
    if (row.taxCode !== null) needs.push('manageTax')
  }
  if (evaluation.action === 'UPDATE' && evaluation.updateFields.length > 0) {
    needs.push('updateProducts')
    if (evaluation.updateFields.includes('TAX')) needs.push('manageTax')
  }
  if (evaluation.createCategory) needs.push('createCategories')
  if (evaluation.linkSupplier) needs.push('linkSuppliers')
  if (evaluation.stockMode === 'OPENING') needs.push('openInventory')
  if (evaluation.stockMode === 'PURCHASE') needs.push('registerPurchases')
  if (evaluation.stockMode === 'ADJUST') needs.push('adjustInventory')

  return needs
}

/** Unidades de negocio por lote del procesador: lotes cortos para no acaparar el único escritor de SQLite. */
export const PROCESS_BATCH = 25
export const TERMINAL_STATUSES: readonly JobStatus[] = ['COMPLETED', 'COMPLETED_WITH_ERRORS', 'CANCELLED', 'FAILED']
