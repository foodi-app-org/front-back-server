// File: domain/types.ts
import { Transaction } from 'sequelize'

export enum StockEventType {
  RESERVE = 'RESERVE',
  DECREMENT = 'DECREMENT',
  RELEASE = 'RELEASE',
  RESTOCK = 'RESTOCK'
}

/**
 * Minimal product fields that Stock module uses
 */
export type ProductStockRow = {
  pId: string
  stock: number | null
  manageStock: boolean | null
  previousStock?: number | null
  ProQuantity?: number | null
  pCodeRef?: string | null
}

/**
 * Discriminador del origen de una unidad en inventario: producto principal o
 * complemento (extra). Permite a la UI distinguir ambos en una tabla única.
 */
export type ManagedUnitKind = 'PRODUCT' | 'EXTRA'

/**
 * Fila normalizada de "unidades en inventario": unifica productos
 * (`product_models`) y complementos (`products_extras`) manejados por
 * inventario y con existencias, en una forma común lista para la tabla.
 */
export type ManagedUnitRow = {
  id: string
  kind: ManagedUnitKind
  name: string
  stock: number
  price: number
  /** Mínimo propio (productos); 0 = usa el umbral de la tienda. */
  minStock?: number
  active: boolean
  /** Imagen propia (ProImage del producto o extraImage del complemento). */
  image?: string | null
  /** Última actualización del registro (ISO). */
  updatedAt?: string | null
  /** Complementos: producto dueño (pId). Productos: null. */
  ownerId?: string | null
}

/** Metadata de paginación (mismo contrato que `productFoodsAll.pagination`). */
export type ManagedUnitsPaginationMeta = {
  totalRecords: number
  totalPages: number
  currentPage: number
}

/** Respuesta paginada del listado de unidades gestionadas en inventario. */
export type ManagedUnitsInStockResult = {
  success: boolean
  message: string
  data: ManagedUnitRow[]
  pagination: ManagedUnitsPaginationMeta
}

/**
 * Options passed to StockService methods
 */
/** Largo de las columnas `stock_history.sourceDocType` / `sourceDocId`. */
export const STOCK_SOURCE_TYPE_MAX = 40
export const STOCK_SOURCE_ID_MAX = 36

/**
 * 2.4: documento que originó un movimiento de kardex (`SALE` + referencia de la venta, `REFUND` + id de
 * la devolución). Se guarda en `stock_history.sourceDocType/sourceDocId`.
 */
export interface StockSourceDocument {
  type: string
  id: string
  /** Origen elegido por quien vende (`parseStockOrigin`); ausente = orden de entrada. */
  stockOrigin?: string | null
}

/**
 * Columnas de origen de una fila de kardex. Un origen ausente o que no cabe en las columnas se guarda
 * como NULL (nunca truncado: un identificador cortado apuntaría a otro documento).
 */
export const stockSourceColumns = (source: StockSourceDocument | null | undefined): { sourceDocType: string | null, sourceDocId: string | null } => {
  const type = source?.type?.trim() ?? ''
  const id = source?.id?.trim() ?? ''

  return type !== '' && id !== '' && type.length <= STOCK_SOURCE_TYPE_MAX && id.length <= STOCK_SOURCE_ID_MAX
    ? { sourceDocType: type, sourceDocId: id }
    : { sourceDocType: null, sourceDocId: null }
}

export type StockServiceOptions = {
  /** 2.4: documento de origen del movimiento (venta, devolución). */
  source?: StockSourceDocument | null
  /** Quién registra el movimiento, para el kardex. */
  actorId?: string | null
  allowNegativeStock?: boolean
  reservationTTL?: number // ms
  stockThresholdAlert?: number
  context?: { tenant?: string; userId?: string }
}

/**
 * Generic repository transaction param
 */
export type MaybeTransaction = Transaction | undefined
