/**
 * Dos documentos concurrentes sobre la MISMA línea de recepción (facturar o devolver al proveedor) en PostgreSQL.
 *
 * Transcrito: `SequelizeSupplierInvoiceRepository.register` (lee las líneas de recepción, bloquea la recepción, valida
 * lo pendiente y escribe `qtyInvoiced`) y `SequelizeSupplierCreditNoteRepository.returnGoods` (lee la línea, bloquea la
 * recepción, valida lo pendiente y escribe `qtyReturned`). En PostgreSQL las escrituras van en READ COMMITTED: entre
 * la lectura de la línea y el bloqueo de la recepción puede confirmar otra transacción. En SQLite las transacciones de
 * escritura van en cola (IMMEDIATE) y esta intercalación no existe.
 * `begin` = lectura de la línea sin bloqueo; `commit` = bloqueo de la recepción + validación + escritura + commit.
 *
 * Cotas: una línea de 2 unidades, dos transacciones, cantidades 1|2.
 * Fuera del modelo: importes, valoración, varias líneas por documento.
 */
type Tx = 'x' | 'y'
type Kind = 'NONE' | 'INVOICE' | 'RETURN'
const QTY = 2
/** Tras el bloqueo de la recepción se vuelve a leer la línea (corrección FV-03). */
const REREAD_AFTER_LOCK = true

let qtyInvoiced = 0
let qtyReturned = 0
/** Unidades facturadas y devueltas según los documentos confirmados. */
let invoicedByDocuments = 0
let returnedByDocuments = 0

let kindX: Kind = 'NONE'
let askX = 0
let seenInvoicedX = 0
let seenReturnedX = 0
let kindY: Kind = 'NONE'
let askY = 0
let seenInvoicedY = 0
let seenReturnedY = 0

/** Lectura de la línea de recepción, antes de bloquear la recepción. */
export function begin (tx: Tx, kind: 'INVOICE' | 'RETURN', qty: 1 | 2) {
  if ((tx === 'x' ? kindX : kindY) !== 'NONE') return
  if (invoicedByDocuments + returnedByDocuments >= QTY) return // cota: sin documentos nuevos cuando ya no queda nada
  if (tx === 'x') { kindX = kind; askX = qty; seenInvoicedX = qtyInvoiced; seenReturnedX = qtyReturned } else { kindY = kind; askY = qty; seenInvoicedY = qtyInvoiced; seenReturnedY = qtyReturned }
}

/** Bloqueo de la recepción, validación de lo pendiente, escritura y commit. */
export function commit (tx: Tx) {
  const kind = tx === 'x' ? kindX : kindY
  if (kind === 'NONE') return
  const ask = tx === 'x' ? askX : askY
  const invoiced = REREAD_AFTER_LOCK ? qtyInvoiced : tx === 'x' ? seenInvoicedX : seenInvoicedY
  const returned = REREAD_AFTER_LOCK ? qtyReturned : tx === 'x' ? seenReturnedX : seenReturnedY
  if (tx === 'x') { kindX = 'NONE'; askX = 0; seenInvoicedX = 0; seenReturnedX = 0 } else { kindY = 'NONE'; askY = 0; seenInvoicedY = 0; seenReturnedY = 0 }
  if (ask > QTY - invoiced - returned) return // PURCHASE_INVOICE_EXCEEDS_RECEIPT / PURCHASE_RETURN_EXCEEDS_PENDING
  if (kind === 'INVOICE') { qtyInvoiced = invoiced + ask; invoicedByDocuments += ask } else { qtyReturned = returned + ask; returnedByDocuments += ask }
}

/** Nunca se factura ni se devuelve más de lo recibido. */
export const neverBeyondReceived = () => invoicedByDocuments + returnedByDocuments <= QTY && qtyInvoiced + qtyReturned <= QTY
/** Los contadores de la línea son la suma de los documentos confirmados (sin actualizaciones perdidas). */
export const lineCountersMatchDocuments = () => qtyInvoiced === invoicedByDocuments && qtyReturned === returnedByDocuments
