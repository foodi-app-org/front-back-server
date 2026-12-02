import { createHash, randomUUID } from 'node:crypto'
import type { SaleRefundsRepository, RefundSaleSnapshot, StoredRefund } from '../../domain/repositories/sale-refunds.repository'
import type { RequestSaleRefundInput, ConfirmExternalSaleRefundInput, CancelSaleRefundInput, SaleRefund, SaleRefundItem, RefundLineRequest } from '../../domain/refund.entity'
import { allocateMerchandise, ensure, qty, refundDelta, refundTaxDelta, roundedCashRefund } from '../../domain/refund-math'

export type RefundActor = { id: string; storeId: string }
const now = () => new Date().toISOString()
const HASH_MAX = 9007199254740991n
function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function token(value: unknown, name: string, max = 100): string {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max,
    'REFUND_INVALID_INPUT', `${name} requerido o demasiado largo`)
  return value.trim()
}
function summarize(refunds: readonly StoredRefund[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const r of refunds) {
    if (r.status === 'CANCELLED') continue
    for (const line of r.items) totals.set(line.shoppingCartId,
      (totals.get(line.shoppingCartId) ?? 0) + line.quantity)
  }
  return totals
}
function validateSale(snapshot: RefundSaleSnapshot): void {
  ensure(snapshot.lines.length > 0 && snapshot.lines.length <= 1000,
    'REFUND_SALE_INVALID', 'La venta no tiene detalles verificables')
  const gross = snapshot.lines.reduce((sum, l) => sum + l.grossMinor, 0n)
  ensure(gross === snapshot.grossMinor, 'REFUND_FINANCIAL_MISMATCH',
    'El bruto de la venta y sus líneas históricas no coinciden. Requiere conciliación antes de devolver')
  // TAX-2.5: el neto de una venta con impuesto excluido supera al bruto exactamente en ese impuesto.
  ensure(snapshot.netMinor >= 0n && snapshot.netMinor - addedTax(snapshot) <= snapshot.grossMinor,
    'REFUND_FINANCIAL_MISMATCH', 'El neto de la venta original no es verificable')
  ensure(snapshot.payment.saleId === snapshot.id,
    'REFUND_PAYMENT_MISMATCH', 'El pago original no corresponde a la venta')
  ensure(snapshot.payment.amountAppliedMinor >= snapshot.netMinor,
    'REFUND_PAYMENT_MISMATCH', 'El pago original es inferior a la mercancía neta')
  ensure(snapshot.payment.settlementAmountMinor >= 0n && snapshot.payment.settlementAmountMinor <= HASH_MAX,
    'REFUND_PAYMENT_MISMATCH', 'La liquidación original es inválida')
}
/** Cobro en efectivo redondeado hacia abajo con consentimiento (settlement < applied). */
function cashRounded(snapshot: RefundSaleSnapshot): boolean {
  return snapshot.payment.paymentKind === 'CASH' && snapshot.payment.settlementAmountMinor < snapshot.payment.amountAppliedMinor
}
/** Efectivo cobrado atribuible a la mercancía: neto menos lo que absorbió el redondeo. */
function physicalNet(snapshot: RefundSaleSnapshot): bigint {
  const value = snapshot.netMinor - (snapshot.payment.amountAppliedMinor - snapshot.payment.settlementAmountMinor)
  return value > 0n ? value : 0n
}
/** Venta registrada por el motor fiscal: su devolución reparte base/impuesto con el snapshot. */
function taxVersioned(snapshot: RefundSaleSnapshot): boolean {
  return snapshot.taxEngineVersion != null && snapshot.taxEngineVersion >= 1
}
/** Impuesto excluido (sumado al precio) persistido en las líneas; 0 en ventas antiguas. */
function addedTax(snapshot: RefundSaleSnapshot): bigint {
  if (!taxVersioned(snapshot)) return 0n
  return snapshot.lines.reduce((sum, line) => sum + (line.tax && !line.tax.included ? line.tax.taxMinor : 0n), 0n)
}
/**
 * Neto de cada línea. Venta antigua: reparto del neto por bruto (regla actual). Venta con impuesto
 * excluido: se reparte por bruto el neto SIN ese impuesto y cada línea suma el suyo, de modo que el
 * cliente recupera lo que pagó por la línea, impuesto excluido incluido (y nunca el de otra línea).
 */
function allocateLines(sale: RefundSaleSnapshot) {
  const base = refundableBase(sale)
  // H6: en ventas con versión fiscal el peso es lo cobrado por cada línea según su snapshot, no el bruto.
  if (taxVersioned(sale)) return allocateMerchandise(paidWeights(sale), base)
  const added = addedTax(sale)
  const lines = sale.lines.map(l => ({ lineId: l.lineId, soldQuantity: l.soldQuantity, grossMinor: l.grossMinor }))
  if (added === 0n || base !== sale.netMinor) return allocateMerchandise(lines, base)
  ensure(added <= base, 'REFUND_FINANCIAL_MISMATCH', 'El impuesto excluido supera el neto de la venta')
  const own = new Map(sale.lines.map(l => [l.lineId, l.tax && !l.tax.included ? l.tax.taxMinor : 0n]))
  return allocateMerchandise(lines, base - added).map(l => ({ ...l, netMinor: l.netMinor + (own.get(l.lineId) ?? 0n) }))
}
/**
 * H6 (taxEngineVersion >= 1): peso de reparto = lo cobrado por la línea según el snapshot persistido,
 * taxBase + taxAmount (incluido: el neto; excluido: base más su impuesto sumado, que el cliente recupera).
 * El bruto no sirve: cortesías en extras o descuentos no proporcionales desvían base e impuesto devueltos
 * y harían fallar impuesto <= neto. Las líneas sin snapshot (no gravadas) reparten por bruto el resto.
 * Sin tope de efectivo, Σ pesos = netMinor y cada línea recibe exactamente su importe persistido.
 */
function paidWeights(sale: RefundSaleSnapshot) {
  const taxedPaid = sale.lines.reduce((sum, l) => sum + (l.tax ? l.tax.baseMinor + l.tax.taxMinor : 0n), 0n)
  const rest = sale.netMinor - taxedPaid
  const untaxed = sale.lines.filter(l => !l.tax).map(l => ({ lineId: l.lineId, soldQuantity: l.soldQuantity, grossMinor: l.grossMinor }))
  ensure(rest >= 0n && (untaxed.length > 0 || rest === 0n), 'REFUND_FINANCIAL_MISMATCH',
    'El neto de la venta no coincide con el snapshot fiscal de sus líneas. Requiere conciliación antes de devolver')
  const restByLine = new Map(untaxed.length ? allocateMerchandise(untaxed, rest).map(l => [l.lineId, l.netMinor]) : [])
  return sale.lines.map(l => ({ lineId: l.lineId, soldQuantity: l.soldQuantity,
    grossMinor: l.tax ? l.tax.baseMinor + l.tax.taxMinor : restByLine.get(l.lineId) ?? 0n }))
}
function refundableBase(snapshot: RefundSaleSnapshot): bigint {
  // Delivery/tips are NEVER silently refunded. Physical CASH must never exceed actual cash collected.
  // Redondeo: se devuelve toda la mercancía (comercial) y el efectivo se limita en roundedCashRefund.
  if (cashRounded(snapshot)) return snapshot.netMinor
  return snapshot.payment.paymentKind === 'CASH'
    ? (snapshot.netMinor < snapshot.payment.settlementAmountMinor ? snapshot.netMinor : snapshot.payment.settlementAmountMinor)
    : snapshot.netMinor
}
function resolveItems(input: RequestSaleRefundInput, snapshot: RefundSaleSnapshot,
  used: ReadonlyMap<string, number>): RefundLineRequest[] {
  ensure(input.scope === 'FULL_REMAINING' || input.scope === 'SELECTED', 'REFUND_SCOPE', 'Alcance inválido')
  if (input.scope === 'FULL_REMAINING') {
    ensure(!input.items?.length, 'REFUND_SCOPE', 'La devolución total restante no recibe líneas manuales')
    return snapshot.lines.flatMap(line => {
      const remain = line.soldQuantity - (used.get(line.lineId) ?? 0)
      return remain > 0 ? [{ shoppingCartId: line.lineId, quantity: remain, disposition: input.defaultDisposition ?? 'RESTOCK' }] : []
    })
  }
  ensure(Array.isArray(input.items) && input.items.length > 0 && input.items.length <= 1000,
    'REFUND_LINES', 'Selecciona al menos un producto')
  return input.items.map(line => ({
    shoppingCartId: token(line.shoppingCartId, 'Línea'),
    quantity: qty(line.quantity),
    disposition: line.disposition
  }))
}

type LineTaxSplit = { taxCode: string, rate: string, baseMinor: bigint, taxMinor: bigint }
type PlannedLine = { lineId: string, quantity: number, amountMinor: bigint, disposition: RefundLineRequest['disposition'], tax: LineTaxSplit | null }
/**
 * Líneas e importe comercial de una devolución. Única fuente para request y quoteCash:
 * lo que se cotiza es exactamente lo que se registra.
 */
function planRefund(input: RequestSaleRefundInput, sale: RefundSaleSnapshot, existing: readonly StoredRefund[]) {
  const used = summarize(existing)
  const selected = resolveItems(input, sale, used)
  ensure(selected.length > 0, 'REFUND_NOTHING_LEFT', 'No quedan unidades por devolver')
  const byId = new Map(sale.lines.map(line => [line.lineId, line]))
  const allocations = new Map(allocateLines(sale).map(l => [l.lineId, l.netMinor]))
  const selectedIds = new Set<string>()
  const previousByLine = new Map<string, number>()
  const lines: PlannedLine[] = []
  let total = 0n
  for (const chosen of selected) {
    ensure(!selectedIds.has(chosen.shoppingCartId), 'REFUND_DUPLICATE_LINE', 'No repitas una línea en la devolución')
    selectedIds.add(chosen.shoppingCartId)
    ensure(chosen.disposition === 'RESTOCK' || chosen.disposition === 'DAMAGED' || chosen.disposition === 'NO_STOCK',
      'REFUND_INVALID_DISPOSITION', 'Indica si el producto vuelve a inventario')
    const sold = byId.get(chosen.shoppingCartId)
    ensure(sold, 'REFUND_LINE_NOT_FOUND', 'Esta línea no pertenece a la venta')
    const prev = used.get(sold.lineId) ?? 0
    const lineNet = allocations.get(sold.lineId)!
    const value = refundDelta(lineNet, sold.soldQuantity, prev, qty(chosen.quantity))
    // TAX-2.5: el impuesto devuelto sale del snapshot de la línea; la base es el resto del importe.
    // D-14: el INC de una bolsa en cortesía lo asumió el comercio (no se cobró): la devolución no lo reintegra al cliente.
    const taxMinor = taxVersioned(sale) && sold.tax
      ? (lineNet === 0n && sold.grossMinor === 0n ? 0n : refundTaxDelta(lineNet, sold.tax.taxMinor, sold.soldQuantity, prev, chosen.quantity, sold.tax.perUnit === true))
      : null
    const tax = taxMinor !== null && sold.tax
      ? { taxCode: sold.tax.taxCode, rate: sold.tax.rate, baseMinor: value - taxMinor, taxMinor }
      : null
    previousByLine.set(sold.lineId, prev)
    total += value
    lines.push({ lineId: sold.lineId, quantity: chosen.quantity, amountMinor: value, disposition: chosen.disposition, tax })
  }
  ensure(total <= refundableBase(sale) && total <= HASH_MAX, 'REFUND_AMOUNT', 'Importe de devolución inválido')
  return { lines, total, byId, previousByLine }
}
/** Efectivo a entregar según la unidad del turno; undefined = el importe (venta sin redondeo). */
function physicalCash(sale: RefundSaleSnapshot, existing: readonly StoredRefund[], total: bigint): ((unit: bigint) => bigint) | undefined {
  if (!cashRounded(sale)) return undefined
  const before = existing.filter(r => r.status !== 'CANCELLED').reduce((sum, r) => sum + BigInt(r.amountMinor), 0n)
  return (unit: bigint) => roundedCashRefund({ netMinor: sale.netMinor, physicalNetMinor: physicalNet(sale), unitMinor: unit,
    refundedBeforeMinor: before, amountMinor: total })
}

export class ManageSaleRefundsUseCase {
  constructor(private readonly repository: SaleRefundsRepository, private readonly actor: RefundActor) {
    ensure(repository.idStore === actor.storeId && Boolean(actor.id), 'REFUND_FORBIDDEN', 'Comercio u operador inválido')
  }

  async preview(saleReference: string) {
    return this.repository.read(async work => {
      const sale = await work.loadSale(token(saleReference, 'Referencia de venta'))
      validateSale(sale)
      const refunds = await work.listSaleRefunds(sale.id)
      const used = summarize(refunds)
      const alloc = allocateLines(sale)
      return {
        saleReference: sale.reference,
        saleId: sale.id,
        paymentKind: sale.payment.paymentKind,
        merchandiseNetMinor: sale.netMinor.toString(),
        refundableMerchandiseMinor: refundableBase(sale).toString(),
        lines: alloc.map(l => ({
          shoppingCartId: l.lineId,
          productName: sale.lines.find(x => x.lineId === l.lineId)?.productName ?? 'Producto',
          soldQuantity: l.soldQuantity,
          alreadyReservedQuantity: used.get(l.lineId) ?? 0,
          remainingQuantity: l.soldQuantity - (used.get(l.lineId) ?? 0),
          allocatedMinor: l.netMinor.toString()
        }))
      }
    })
  }

  /**
   * Cotiza sin escribir nada el efectivo exacto que se entregaría con esta devolución,
   * con la misma lógica que request. El cajero lo ve antes de confirmar la entrega.
   */
  async quoteCash(input: Pick<RequestSaleRefundInput, 'saleReference' | 'scope' | 'items' | 'defaultDisposition' | 'cashSessionId'>) {
    return this.repository.read(async work => {
      const sale = await work.loadSale(token(input.saleReference, 'Referencia de venta'))
      validateSale(sale)
      ensure(sale.payment.paymentKind === 'CASH', 'REFUND_WRONG_METHOD', 'La venta original no se cobró en efectivo')
      const existing = await work.listSaleRefunds(sale.id)
      const plan = planRefund(input as RequestSaleRefundInput, sale, existing)
      const unit = await work.cashUnit(token(input.cashSessionId, 'Sesión de caja'))
      const physicalOf = physicalCash(sale, existing, plan.total)
      const cash = physicalOf ? physicalOf(unit) : plan.total
      return { amountMinor: plan.total.toString(), cashMinor: cash.toString(), roundingMinor: (cash - plan.total).toString(),
        representable: cash % unit === 0n }
    })
  }

  async list(saleReference: string): Promise<StoredRefund[]> {
    return this.repository.read(async work => {
      const sale = await work.loadSale(token(saleReference, 'Referencia'))
      return work.listSaleRefunds(sale.id)
    })
  }

  async request(input: RequestSaleRefundInput): Promise<StoredRefund> {
    const reference = token(input.saleReference, 'Referencia de venta')
    const key = token(input.idempotencyKey, 'Clave de idempotencia')
    const reason = token(input.reason, 'Motivo de devolución', 1000)
    // El efectivo esperado es un guard, no identidad: un reintento (p. ej. recuperación de anulación) sin él es el mismo request.
    const { expectedCashMinor, ...identity } = input
    const expectedText = expectedCashMinor == null ? null : token(expectedCashMinor, 'Efectivo cotizado', 20)
    ensure(expectedText === null || /^(0|[1-9]\d{0,15})$/.test(expectedText), 'REFUND_INVALID_INPUT', 'Efectivo cotizado inválido')
    const expected = expectedText === null ? null : BigInt(expectedText)
    const hashValue = hash({ input: { ...identity, saleReference: reference, reason, idempotencyKey: key }, actor: this.actor.id })
    return this.repository.transaction(async work => {
      // Locks the order header before reading refund totals, serializing competing refunds.
      await work.lockSale(reference)
      const previous = await work.findByKey(key)
      if (previous) {
        ensure(previous.requestHash === hashValue, 'REFUND_IDEMPOTENCY_CONFLICT', 'Esta clave corresponde a otra devolución')
        return previous
      }
      const sale = await work.loadSale(reference)
      validateSale(sale)
      const existing = await work.listSaleRefunds(sale.id)
      // Only one in-flight external refund per sale; prevents unstable extra restock ordering.
      ensure(!existing.some(r => r.status === 'PENDING_EXTERNAL'), 'REFUND_PENDING_EXISTS',
        'Confirma o cancela la devolución externa pendiente antes de iniciar otra')
      const plan = planRefund(input, sale, existing)
      const at = now()
      const refund: SaleRefund = {
        id: randomUUID(), idStore: this.actor.storeId, saleId: sale.id,
        originalPaymentId: sale.payment.id, saleReference: reference,
        cashSessionId: sale.payment.paymentKind === 'CASH' ? token(input.cashSessionId, 'Sesión de caja') : null,
        scope: input.scope,
        status: sale.payment.paymentKind === 'CASH' ? 'COMPLETED' : 'PENDING_EXTERNAL',
        amountMinor: '0', reason, requestedBy: this.actor.id, requestedAt: at,
        idempotencyKey: key, requestHash: hashValue, confirmedBy: null, confirmedAt: null,
        paymentId: null, externalReference: null, cancelReason: null, cancelledBy: null, cancelledAt: null,
        // Solo con versión: una venta antigua inserta exactamente las columnas de siempre.
        ...(taxVersioned(sale) ? { taxEngineVersion: sale.taxEngineVersion } : {})
      }
      const items: SaleRefundItem[] = plan.lines.map(line => ({ id: randomUUID(), idStore: this.actor.storeId, refundId: refund.id,
        shoppingCartId: line.lineId, quantity: line.quantity, amountMinor: line.amountMinor.toString(), disposition: line.disposition,
        ...(taxVersioned(sale) ? {
          taxCode: line.tax?.taxCode ?? null, taxRate: line.tax?.rate ?? null,
          taxBaseMinor: line.tax ? line.tax.baseMinor.toString() : null, taxAmountMinor: line.tax ? line.tax.taxMinor.toString() : null
        } : {}) }))
      const total = plan.total
      const byId = plan.byId
      const previousByLine = plan.previousByLine
      refund.amountMinor = total.toString()
      await work.insertRefund(refund, items)
      if (refund.status === 'COMPLETED') {
        // Cash leaves this active session exactly once, as a REFUND_CASH movement.
        // Lo entregado debe ser lo que el cajero vio en la cotización (otra devolución o un cambio de turno lo alteran).
        const physicalOf = physicalCash(sale, existing, total)
        const paymentId = await work.settleCash(refund, sale.payment, this.actor.id, (unit: bigint) => {
          const cash = physicalOf ? physicalOf(unit) : total
          ensure(expected === null || cash === expected, 'REFUND_CASH_CHANGED', 'El efectivo a entregar cambió desde la revisión. Vuelve a revisar la devolución')
          return cash
        })
        for (const item of items) {
          if (item.disposition !== 'RESTOCK') continue
          await work.restoreStock(refund, byId.get(item.shoppingCartId)!, item, previousByLine.get(item.shoppingCartId)!)
        }
        await work.markCompleted(refund.id, { paymentId, confirmedBy: this.actor.id,
          confirmedAt: at, externalReference: null, confirmationKey: null, confirmationHash: null })
      }
      return (await work.getRefund(refund.id))!
    })
  }

  async confirmExternal(input: ConfirmExternalSaleRefundInput): Promise<StoredRefund> {
    const refundId = token(input.refundId, 'Devolución')
    const key = token(input.idempotencyKey, 'Clave de confirmación')
    const externalReference = token(input.externalReference, 'Comprobante externo', 200)
    ensure(input.externallyVerified === true, 'REFUND_NOT_VERIFIED', 'Verifica primero el reembolso en el proveedor')
    const hashed = hash({ refundId, externalReference, key, actorId: this.actor.id })
    return this.repository.transaction(async work => {
      const before = await work.getRefund(refundId)
      ensure(before, 'REFUND_NOT_FOUND', 'Devolución no encontrada')
      await work.lockSale(before.saleReference)
      const refund = await work.getRefund(refundId)
      ensure(refund, 'REFUND_NOT_FOUND', 'Devolución no encontrada')
      const decision = await work.loadDecision(refundId)
      if (refund.status === 'COMPLETED') {
        ensure(decision?.confirmationKey === key && decision?.confirmationHash === hashed,
          'REFUND_IDEMPOTENCY_CONFLICT', 'La devolución ya se confirmó')
        return refund
      }
      ensure(refund.status === 'PENDING_EXTERNAL', 'REFUND_INVALID_STATE', 'La devolución ya no está pendiente')
      // Explicit two-person rule, disabled only by an opt-in development flag at the GraphQL boundary.
      ensure(refund.requestedBy !== this.actor.id ||
        (process.env.NODE_ENV !== 'production' && process.env.VENTY_REFUNDS_ALLOW_SELF_CONFIRMATION === 'true'),
        'REFUND_SECOND_APPROVER_REQUIRED', 'Otro supervisor debe confirmar el desembolso externo')
      const sale = await work.loadSale(refund.saleReference)
      validateSale(sale)
      ensure(sale.payment.paymentKind !== 'CASH', 'REFUND_INVALID_STATE', 'El efectivo se confirma al entregar el dinero')
      const paymentId = await work.settleExternal(refund, sale.payment, this.actor.id, externalReference)
      // Prior reserved qty excludes this refund so the extra-restock proportion is stable.
      const all = await work.listSaleRefunds(sale.id)
      const earlier = summarize(all.filter(r => r.id !== refundId))
      const byId = new Map(sale.lines.map(line => [line.lineId, line]))
      for (const item of refund.items) {
        if (item.disposition !== 'RESTOCK') continue
        const sold = byId.get(item.shoppingCartId)
        ensure(sold, 'REFUND_LINE_NOT_FOUND', 'La línea vendida desapareció')
        await work.restoreStock(refund, sold, item, earlier.get(sold.lineId) ?? 0)
      }
      await work.markCompleted(refund.id, { paymentId, confirmedBy: this.actor.id, confirmedAt: now(),
        externalReference, confirmationKey: key, confirmationHash: hashed })
      return (await work.getRefund(refund.id))!
    })
  }

  async cancel(input: CancelSaleRefundInput): Promise<StoredRefund> {
    const refundId = token(input.refundId, 'Devolución')
    const reason = token(input.reason, 'Motivo de cancelación', 1000)
    const key = token(input.idempotencyKey, 'Clave de cancelación')
    const hashed = hash({ refundId, reason, key, actorId: this.actor.id })
    return this.repository.transaction(async work => {
      const before = await work.getRefund(refundId)
      ensure(before, 'REFUND_NOT_FOUND', 'Devolución no encontrada')
      await work.lockSale(before.saleReference)
      const refund = await work.getRefund(refundId)
      ensure(refund, 'REFUND_NOT_FOUND', 'Devolución no encontrada')
      if (refund.status === 'CANCELLED') {
        const decision = await work.loadDecision(refundId)
        ensure(decision?.cancelKey === key && decision?.cancelHash === hashed,
          'REFUND_IDEMPOTENCY_CONFLICT', 'La devolución ya fue cancelada')
        return refund
      }
      ensure(refund.status === 'PENDING_EXTERNAL', 'REFUND_INVALID_STATE',
        'No se puede cancelar un reembolso que ya fue entregado o confirmado')
      await work.markCancelled(refund.id, { cancelledBy: this.actor.id, cancelledAt: now(),
        cancelReason: reason, cancelKey: key, cancelHash: hashed })
      return (await work.getRefund(refund.id))!
    })
  }
}
