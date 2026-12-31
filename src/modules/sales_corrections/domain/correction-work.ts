import type { EntryDraft } from '@modules/accounting/domain/journal'
import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashMovement, CashSession } from '@modules/cash_management/domain/entities/cash.entity'
import type { PaymentKind, SalePayment } from '@modules/payments/domain/entities/sale-payment.entity'
import type { RefundWork } from '@modules/sales_refunds/domain/repositories/sale-refunds.repository'
import type { SoldLineTerms } from '@modules/status_order/application/register-sale/register-sale.ports'

import type {
 AddedLineDraft, CorrectionStatus, SaleCorrection
} from './sale-correction'
import type { CostRow } from './sale-costs'

export interface PaymentMethod { payId: string, name: string, kind: PaymentKind, icon: string | null }

/** Línea de la venta guardada, con las condiciones con las que se cobró. */
export interface SoldLine {
  lineId: string
  productId: string
  name: string
  /** Código y código de barras con los que se vendió. */
  reference: string | null
  barcode: string | null
  quantity: number
  free: boolean
  comments: string | null
  terms: SoldLineTerms
  extras: Array<{ extraId: string, name: string, quantity: number, unitPrice: number }>
  /** Opciones elegidas, en la forma que recibe el registro de la venta. */
  optionals: Array<Record<string, unknown>>
}
export interface SoldSale {
  saleId: string
  reference: string
  createdAt: Date
  clientId: string | null
  netMinor: bigint
  taxMinor: bigint
  discountMinor: bigint
  discount: { type: 'PERCENT' | 'AMOUNT', value: number } | null
  lines: SoldLine[]
}
export interface CatalogLine { name: string, terms: SoldLineTerms, extras: Array<{ extraId: string, name: string, quantity: number, unitPrice: number }> }
/** Cómo está hoy en el catálogo algo que se vendió. `state`: 1 activo, 0 desactivado o eliminado de forma recuperable, -1 archivado. */
export interface CatalogStatus { state: number, image: string | null, productId: string }
export const unitKey = ({ unitType, unitId }: UnitRef): string => `${unitType}:${unitId}`
export interface UnitRef { unitType: 'PRODUCT' | 'EXTRA', unitId: string }
/** `keptByOriginal`: la unidad ya no controla inventario, no volvió y su costo se quedó en la venta original. */
export interface ReturnedCost { qty: number, costMinor: bigint, keptByOriginal?: boolean }

export interface NewVersion {
  reference: string
  clientId: string | null
  method: PaymentMethod
  sessionId: string
  actor: Actor
  idempotencyKey: string
  /** Neto y efectivo exacto, ya calculados por el motor de precios. */
  netMinor: bigint
  settledMinor: bigint
  rounding: 'DOWN' | 'UP' | null
  discount: { type: 'PERCENT' | 'AMOUNT', value: number } | null
  /** `fromLineId`: línea de la venta original que continúa; null si se agrega. */
  lines: Array<{ fromLineId: string | null, productId: string, quantity: number, free: boolean, comments: string | null, extras: Array<{ extraId: string, name: string, quantity: number, unitPrice: number }>
    optionals: Array<Record<string, unknown>>, terms: SoldLineTerms | null }>
  returned: ReadonlyMap<string, ReturnedCost>
  /** Venta de la que nace: mesa, canal y vendedores se copian de ella. */
  originalSaleId: string
  externalReference: string | null
}

/** Todo lo que una corrección lee y escribe, en una sola transacción del comercio. */
export interface CorrectionWork {
  refunds: RefundWork
  // Registro y bitácora
  get: (id: string) => Promise<SaleCorrection | null>
  lock: (id: string) => Promise<SaleCorrection | null>
  findByKey: (key: string) => Promise<SaleCorrection | null>
  openOf: (saleId: string) => Promise<SaleCorrection | null>
  list: (filter: { saleReference?: string | null, status?: CorrectionStatus | null, open?: boolean | null, requestedBy?: string | null, limit: number }) => Promise<SaleCorrection[]>
  insert: (correction: SaleCorrection) => Promise<void>
  /** Cambia de estado solo si sigue en uno de `from`; false si alguien se adelantó. */
  transition: (id: string, from: readonly CorrectionStatus[], patch: Partial<SaleCorrection>) => Promise<boolean>
  record: (correctionId: string, event: CorrectionStatus, actorId: string, detail?: Record<string, unknown>) => Promise<void>
  /** Correcciones aplicadas que unen esta venta con sus versiones anteriores y siguientes, en orden. */
  versions: (saleId: string) => Promise<SaleCorrection[]>
  // Venta
  referenceTaken: (reference: string) => Promise<boolean>
  sale: (reference: string) => Promise<SoldSale | null>
  hasActiveCancellation: (saleId: string) => Promise<boolean>
  hasFiscalDocument: (reference: string) => Promise<boolean>
  payments: (saleId: string) => Promise<SalePayment[]>
  method: (payId: string) => Promise<PaymentMethod | null>
  methods: () => Promise<PaymentMethod[]>
  setSaleMethod: (saleId: string, payId: string) => Promise<void>
  // Caja
  session: (id: string, lock?: boolean) => Promise<CashSession | null>
  registerName: (registerId: string) => Promise<string>
  /** Otras ventas que ya usaron esa referencia de pago. */
  proofUses: (externalReference: string, exceptSaleId: string) => Promise<number>
  /** Cobro con QR verificado: si `payId` es su medio, si alguna de esas ventas se pagó con él y si la referencia ya acreditó un pago. */
  walletFacts: (query: { payId: string, saleIds: string[], reference: string | null }) => Promise<{ verifiedMethod: boolean, collected: boolean, referenceUsed: boolean }>
  personName: (userId: string) => Promise<string>
  /** Motivo por el que ese turno no acepta el medio; null si lo acepta. */
  methodRejection: (sessionId: string, payId: string) => Promise<string | null>
  saleMovement: (paymentId: string) => Promise<CashMovement | null>
  /** Σ de lo que otras correcciones ya explicaron con el arqueo de ese turno. */
  countExplained: (sessionId: string) => Promise<bigint>
  replacePayment: (previous: SalePayment, next: SalePayment) => Promise<void>
  moveCash: (session: CashSession, actor: Actor, movement: { type: 'SALE_CASH' | 'REVERSAL', direction: 'IN' | 'OUT', amountMinor: bigint, paymentId?: string, originalMovementId?: string, reason: string, reference: string, key: string }) => Promise<void>
  post: (entry: EntryDraft) => Promise<void>
  // Contenido
  catalogLine: (line: AddedLineDraft) => Promise<CatalogLine>
  /** Precio actual de complementos que se agregan a una línea ya vendida. */
  catalogExtras: (productId: string, extras: Array<{ extraId: string, quantity: number }>) => Promise<CatalogLine['extras']>
  /** Insumos que descuenta hoy esa cantidad del plato; null si no lleva receta. */
  ingredients: (productId: string, quantity: number) => Promise<Array<{ ingredientId: string, name: string, quantity: number }> | null>
  lockCatalog: (productIds: readonly string[], extraIds: readonly string[]) => Promise<void>
  /** Existencias de las unidades que controlan inventario. */
  stock: (units: readonly UnitRef[]) => Promise<Map<string, number>>
  /** Estado actual en el catálogo, por `unitKey`; lo que ya no existe no aparece. */
  catalogStatus: (units: readonly UnitRef[]) => Promise<Map<string, CatalogStatus>>
  /** Filas de costo de la venta; null si el comercio aún no las guarda. */
  costRows: (saleId: string) => Promise<CostRow[] | null>
  registerVersion: (version: NewVersion) => Promise<{ saleId: string }>
}

export interface CorrectionsRepository {
  readonly idStore: string
  transaction: <T>(work: (unit: CorrectionWork) => Promise<T>) => Promise<T>
  read: <T>(work: (unit: CorrectionWork) => Promise<T>) => Promise<T>
  /** Ejecuta todo de verdad y lo revierte: la vista previa es exactamente lo que pasará. */
  rehearse: <T>(work: (unit: CorrectionWork) => Promise<T>) => Promise<T>
}

/**
 * Comprueba que autoriza el propietario, con su clave o con una confirmación de Google hecha para esta corrección
 * (`resource`). Devuelve su identificador; lanza CorrectionError si no corresponde.
 */
export type OwnerVerifier = (credentials: { login: string | null, password: string | null, identityProof: string | null, resource: string, storeId: string, sessionUserId: string }) => Promise<{ userId: string, method: 'PASSWORD' | 'GOOGLE' }>
