import { createHash, randomUUID } from 'node:crypto'

import { posEnv } from '@shared/utils/pos-env'

import { isSuperAdmin } from '../../../cash_management/application/use-cases/cash-operations'
import { MAX_SALE_LINES } from '../../../status_order/domain/sale-limits'
import type {
CancelSaleRefundInput, ConfirmExternalSaleRefundInput, RefundLineRequest,
 RequestSaleRefundInput, SaleRefund, SaleRefundItem, SaleRefundLeg
} from '../../domain/refund.entity'
import {
 refundCashIneligibility, type RefundCashIneligibleReason,
revealRefundCashBalance
} from '../../domain/refund-cash-eligibility'
import {
 isMixed, nextRefundKind, planLegs
} from '../../domain/refund-legs'
import {
 allocateMerchandise, ensure, extraDelta, qty, refundDelta, refundTaxDelta, roundedCashRefund
} from '../../domain/refund-math'
import type {
 PendingRefundSummary, RefundSaleSnapshot, RefundWork, RestockBlock, RestockUnit, SaleRefundsRepository, SoldRefundLine, StoredRefund
} from '../../domain/repositories/sale-refunds.repository'

export type RefundActor = { id: string; storeId: string; rbac?: { isOwner: boolean } }
export type RefundCashOption = {
  sessionId: string; registerId: string; registerName: string | null; eligible: boolean
  reason: RefundCashIneligibleReason | null; cashMinor: string; sufficient: boolean | null
  expectedBalanceMinor: string | null; balanceAfterMinor: string | null
}
const now = () => new Date().toISOString()
const HASH_MAX = 9007199254740991n

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
/** Claves ordenadas en todos los niveles: el orden en que llegan los campos no cambia el hash. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>

  return Object.fromEntries(Object.keys(record).sort()
    .filter(key => record[key] !== undefined).map(key => [key, canonical(record[key])]))
}
/**
 * Identidad canónica de una solicitud: opcionales ausentes ≡ null, líneas por shoppingCartId.
 * Una lista vacía equivale a ninguna (resolveItems las trata igual).
 */
function requestIdentity(identity: Omit<RequestSaleRefundInput, 'expectedCashMinor'>): unknown {
  const items = identity.items?.length
    ? identity.items.map(canonical).sort((a, b) => {
      const [x, y] = [JSON.stringify(a), JSON.stringify(b)]
      const [ka, kb] = [String((a as RefundLineRequest).shoppingCartId), String((b as RefundLineRequest).shoppingCartId)]

      return ka < kb ? -1 : ka > kb ? 1 : x < y ? -1 : x > y ? 1 : 0
    })
    : null

  return canonical({ ...identity, items, defaultDisposition: identity.defaultDisposition ?? null, cashSessionId: identity.cashSessionId ?? null })
}
function token(value: unknown, name: string, max = 100): string {
  ensure(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max,
    'REFUND_INVALID_INPUT', `${name} requerido o demasiado largo`)

  return value.trim()
}
/** Texto opcional: vacío o ausente → null; si viene, se valida la longitud. */
function optionalToken(value: unknown, name: string, max = 100): string | null {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim().length === 0)) return null

  return token(value, name, max)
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
/** Unidades por línea de las devoluciones en un estado (preview: devueltas vs. pendientes). */
function quantitiesIn(refunds: readonly StoredRefund[], status: StoredRefund['status']): Map<string, number> {
  return summarize(refunds.filter(r => r.status === status))
}
export type SaleRefundLineBlockReason = 'NO_REMAINING' | 'PENDING_REFUND'
export function validateSale(snapshot: RefundSaleSnapshot): void {
  ensure(snapshot.lines.length > 0 && snapshot.lines.length <= MAX_SALE_LINES,
    'REFUND_SALE_INVALID', 'La venta no tiene detalles verificables')
  const gross = snapshot.lines.reduce((sum, l) => sum + l.grossMinor, 0n)

  // Los importes viajan en el error: sin ellos un descuadre no se puede diagnosticar desde la pantalla.
  ensure(gross === snapshot.grossMinor, 'REFUND_FINANCIAL_MISMATCH',
    'El bruto de la venta y sus líneas históricas no coinciden. Requiere conciliación antes de devolver', {
      reference: snapshot.reference,
      headerGrossMinor: snapshot.grossMinor.toString(),
      linesGrossMinor: gross.toString(),
      differenceMinor: (snapshot.grossMinor - gross).toString(),
      lines: snapshot.lines.map(l => ({ lineId: l.lineId, soldQuantity: l.soldQuantity, grossMinor: l.grossMinor.toString(), extras: l.extras.length }))
    })
  // TAX-2.5: el neto de una venta con impuesto excluido supera al bruto exactamente en ese impuesto.
  ensure(snapshot.netMinor >= 0n && snapshot.netMinor - addedTax(snapshot) <= snapshot.grossMinor,
    'REFUND_FINANCIAL_MISMATCH', 'El neto de la venta original no es verificable')
  const payments = snapshot.payments ?? [snapshot.payment]

  ensure(payments.every(payment => payment.saleId === snapshot.id),
    'REFUND_PAYMENT_MISMATCH', 'El pago original no corresponde a la venta')
  ensure(payments.reduce((sum, payment) => sum + payment.amountAppliedMinor, 0n) >= snapshot.netMinor,
    'REFUND_PAYMENT_MISMATCH', 'El pago original es inferior a la mercancía neta')
  ensure(payments.every(({ settlementAmountMinor: settled }) => settled >= 0n && settled <= HASH_MAX),
    'REFUND_PAYMENT_MISMATCH', 'La liquidación original es inválida')
}
/** Cobro en efectivo redondeado con consentimiento: hacia abajo (settlement < applied) o hacia arriba (settlement > applied). */
function cashRounded(snapshot: RefundSaleSnapshot): boolean {
  return snapshot.payment.paymentKind === 'CASH' && snapshot.payment.settlementAmountMinor !== snapshot.payment.amountAppliedMinor
}
/** Efectivo cobrado atribuible a la mercancía: neto menos lo que absorbió el redondeo, o más lo que el cliente pagó de más. */
function physicalNet(snapshot: RefundSaleSnapshot): bigint {
  const value = snapshot.netMinor - (snapshot.payment.amountAppliedMinor - snapshot.payment.settlementAmountMinor)

  return value > 0n ? value : 0n
}
/** Venta registrada por el motor fiscal: su devolución reparte base/impuesto con el snapshot. */
export function taxVersioned(snapshot: RefundSaleSnapshot): boolean {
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
  // Venta mixta: cada medio tiene su propio tope (planLegs).
  if (isMixed(snapshot) || cashRounded(snapshot)) return snapshot.netMinor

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
  ensure(Array.isArray(input.items) && input.items.length > 0 && input.items.length <= MAX_SALE_LINES,
    'REFUND_LINES', 'Selecciona al menos un producto')

  return input.items.map(line => ({
    shoppingCartId: token(line.shoppingCartId, 'Línea'),
    quantity: qty(line.quantity),
    disposition: line.disposition
  }))
}

type LineTaxSplit = { taxCode: string, rate: string, baseMinor: bigint, taxMinor: bigint }
type PlannedLine = { lineId: string, quantity: number, amountMinor: bigint, disposition: RefundLineRequest['disposition'], tax: LineTaxSplit | null }
/** Base e impuesto de lo devuelto agrupados por código y tarifa (presentación: IVA/INC por tarifa). Vacío sin snapshot fiscal. */
export type RefundTaxPortion = { taxCode: string, rate: string, baseMinor: string, taxMinor: string }
function taxPortions(splits: ReadonlyArray<LineTaxSplit | null>): RefundTaxPortion[] {
  const groups = new Map<string, { taxCode: string, rate: string, baseMinor: bigint, taxMinor: bigint }>()

  for (const split of splits) {
    if (!split) continue
    const key = `${split.taxCode}|${split.rate}`
    const group = groups.get(key) ?? { taxCode: split.taxCode, rate: split.rate, baseMinor: 0n, taxMinor: 0n }

    group.baseMinor += split.baseMinor
    group.taxMinor += split.taxMinor
    groups.set(key, group)
  }

  return [...groups.values()].map(g => ({ taxCode: g.taxCode, rate: g.rate, baseMinor: g.baseMinor.toString(), taxMinor: g.taxMinor.toString() }))
}
/**
 * Líneas e importe comercial de una devolución. Única fuente para request y quoteCash:
 * lo que se cotiza es exactamente lo que se registra.
 */
export function planRefund(input: RequestSaleRefundInput, sale: RefundSaleSnapshot, existing: readonly StoredRefund[]) {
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
export type SaleRefundRestockBlockReason = 'STOCK_MISSING' | 'STOCK_UNMANAGED'
type RestockEntry = { sold: SoldRefundLine, quantity?: number, previous?: number }
/** Catálogo que tocaría el reintegro: el producto y los complementos con unidades a reintegrar (todos si no hay cantidad). */
function restockUnits(entry: RestockEntry): RestockUnit[] {
  const { sold, quantity, previous } = entry
  const extras = sold.extras.filter(extra => extra.catalogExtraId &&
    (quantity === undefined || extraDelta(extra.soldQuantity, sold.soldQuantity, previous ?? 0, quantity) > 0))

  return [{ kind: 'PRODUCT', id: sold.catalogProductId }, ...extras.map(extra => ({ kind: 'EXTRA' as const, id: extra.catalogExtraId }))]
}
/**
 * Lo que no controla inventario (producto o complemento) no impide reintegrar el resto de la línea: solo queda por
 * fuera (restoreStock). La línea se bloquea si algo que se reintegra no existe en el catálogo o si nada en ella
 * controla inventario. Lo segundo mira la línea completa, igual que la vista previa: devolver una parte que aún no
 * alcanza una unidad del complemento controlado también es válido.
 */
export function blockOf(entry: RestockEntry, blocks: readonly RestockBlock[]): RestockBlock | undefined {
  const blocksOf = (units: readonly RestockUnit[]) => units.flatMap(unit => blocks.find(b => b.kind === unit.kind && b.id === unit.id) ?? [])
  const found = blocksOf(restockUnits(entry))
  const line = restockUnits({ sold: entry.sold })

  return found.find(block => block.reason !== 'UNMANAGED') ?? (blocksOf(line).length === line.length ? found[0] : undefined)
}
function restockReason(block: RestockBlock | undefined): SaleRefundRestockBlockReason | null {
  return !block ? null : block.reason === 'UNMANAGED' ? 'STOCK_UNMANAGED' : 'STOCK_MISSING'
}
/**
 * Valida TODAS las líneas a reintegrar antes de mover stock y las reporta juntas, con el motivo de cada una.
 * Mismos códigos que restoreStock (REFUND_STOCK_MISSING / REFUND_STOCK_UNMANAGED); la transacción revierte todo.
 */
export async function assertRestockable(work: RefundWork, entries: readonly RestockEntry[]): Promise<void> {
  if (!entries.length) return
  const blocks = await work.restockBlocks(entries.flatMap(({ sold }) => restockUnits({ sold })))
  const lines = entries.flatMap(entry => {
    const block = blockOf(entry, blocks)

    return block ? [{ shoppingCartId: entry.sold.lineId, productName: entry.sold.productName, catalogProductId: entry.sold.catalogProductId,
      ...(block.kind === 'EXTRA' ? { catalogExtraId: block.id } : {}), reason: block.reason }] : []
  })

  if (!lines.length) return
  const sentence = (line: typeof lines[number]) => {
    const subject = 'catalogExtraId' in line ? `Un complemento de «${line.productName}»` : `El producto «${line.productName}»`

    return line.reason === 'UNMANAGED' ? `${subject} no controla inventario en este comercio`
      : `${subject} no está en el inventario de este comercio (${line.reason === 'OTHER_STORE' ? 'pertenece a otro comercio' : 'fue eliminado'})`
  }
  const message = `${lines.map(sentence).join('. ')}. Elige «Sin reintegrar» para ${lines.length > 1 ? 'esas líneas' : 'esa línea'} o corrige el catálogo.`

  ensure(lines.every(line => line.reason === 'UNMANAGED'), 'REFUND_STOCK_MISSING', message, { lines })
  ensure(false, 'REFUND_STOCK_UNMANAGED', message, { lines })
}
/** Efectivo a entregar según la unidad del turno; undefined = el importe (venta sin redondeo). */
export function physicalCash(sale: RefundSaleSnapshot, existing: readonly StoredRefund[], total: bigint): ((unit: bigint) => bigint) | undefined {
  if (!cashRounded(sale)) return undefined
  const before = existing.filter(r => r.status !== 'CANCELLED').reduce((sum, r) => sum + BigInt(r.amountMinor), 0n)

  return (unit: bigint) => roundedCashRefund({ netMinor: sale.netMinor, physicalNetMinor: physicalNet(sale), unitMinor: unit,
    refundedBeforeMinor: before, amountMinor: total })
}

/** Efectivo de una devolución según la moneda mínima del turno: en una venta mixta, solo el tramo en efectivo. */
function cashPortion(sale: RefundSaleSnapshot, existing: readonly StoredRefund[], total: bigint): (unit: bigint) => { amountMinor: bigint, cashMinor: bigint } {
  if (isMixed(sale)) return unit => {
    const legs = planLegs(sale, existing, total, unit).filter(({ payment }) => payment.paymentKind === 'CASH')

    return { amountMinor: legs.reduce((sum, leg) => sum + leg.amountMinor, 0n), cashMinor: legs.reduce((sum, leg) => sum + leg.settlementMinor, 0n) }
  }
  const physicalOf = physicalCash(sale, existing, total)

  return unit => ({ amountMinor: total, cashMinor: physicalOf ? physicalOf(unit) : total })
}

/** Devolución externa en curso que bloquea toda nueva solicitud de la venta (una sola definición para preview y request). */
function blockingPendingRefund(refunds: readonly StoredRefund[]): StoredRefund | undefined {
  return refunds.find(r => r.status === 'PENDING_EXTERNAL')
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
      const returned = quantitiesIn(refunds, 'COMPLETED')
      const pending = quantitiesIn(refunds, 'PENDING_EXTERNAL')
      const alloc = allocateLines(sale)
      // Lo que aún se puede devolver, con la misma resta de acumulados que usa la solicitud («todo lo restante»).
      const remainingOf = (l: { lineId: string, soldQuantity: number, netMinor: bigint }): bigint => {
        const left = l.soldQuantity - (used.get(l.lineId) ?? 0)

        return left > 0 ? refundDelta(l.netMinor, l.soldQuantity, used.get(l.lineId) ?? 0, left) : 0n
      }
      const remainingRefundable = alloc.reduce((sum, l) => sum + remainingOf(l), 0n)
      // Impuesto que contiene lo que aún se puede devolver: la misma regla de reparto que la solicitud («todo lo restante»).
      const remainingTaxes = taxPortions(!taxVersioned(sale) ? [] : alloc.map(l => {
        const sold = sale.lines.find(x => x.lineId === l.lineId)
        const left = l.soldQuantity - (used.get(l.lineId) ?? 0)

        if (!sold?.tax || left <= 0) return null
        const value = remainingOf(l)
        const taxMinor = l.netMinor === 0n && sold.grossMinor === 0n ? 0n
          : refundTaxDelta(l.netMinor, sold.tax.taxMinor, l.soldQuantity, used.get(l.lineId) ?? 0, left, sold.tax.perUnit === true)

        return { taxCode: sold.tax.taxCode, rate: sold.tax.rate, baseMinor: value - taxMinor, taxMinor }
      }))
      // Solo informa: una línea no reintegrable se puede devolver con otro destino; el front deshabilita «A inventario».
      const entries = sale.lines.map(sold => ({ sold }))
      const blocks = await work.restockBlocks(entries.flatMap(restockUnits))
      const restockBlock = new Map(entries.map(entry => [entry.sold.lineId, blockOf(entry, blocks)]))

      return {
        saleReference: sale.reference,
        saleId: sale.id,
        paymentKind: isMixed(sale) ? nextRefundKind(sale.payments!, refunds) : sale.payment.paymentKind,
        /** Medios con que se pagó; con más de uno, la devolución se reparte entre ellos. */
        paymentKinds: (sale.payments ?? [sale.payment]).map(({ paymentKind }) => paymentKind),
        merchandiseNetMinor: sale.netMinor.toString(),
        refundableMerchandiseMinor: refundableBase(sale).toString(),
        remainingRefundableMinor: remainingRefundable.toString(),
        remainingTaxes,
        // D8: la misma regla que rechaza request con REFUND_PENDING_EXISTS; bloquea toda la venta, no solo líneas agotadas.
        pendingRefundId: blockingPendingRefund(refunds)?.id ?? null,
        lines: alloc.map(l => {
          const remainingQuantity = l.soldQuantity - (used.get(l.lineId) ?? 0)
          const pendingQuantity = pending.get(l.lineId) ?? 0
          const blockedReason: SaleRefundLineBlockReason | null = remainingQuantity > 0 ? null
            : pendingQuantity > 0 ? 'PENDING_REFUND' : 'NO_REMAINING'

          return {
            shoppingCartId: l.lineId,
            productName: sale.lines.find(x => x.lineId === l.lineId)?.productName ?? 'Producto',
            soldQuantity: l.soldQuantity,
            alreadyReservedQuantity: used.get(l.lineId) ?? 0,
            returnedQuantity: returned.get(l.lineId) ?? 0,
            pendingQuantity,
            remainingQuantity,
            blockedReason,
            restockBlockedReason: restockReason(restockBlock.get(l.lineId)),
            allocatedMinor: l.netMinor.toString(),
            remainingMinor: remainingOf(l).toString()
          }
        })
      }
    })
  }

  /**
   * Cotiza sin escribir nada lo que devolvería la selección en cualquier medio (tarjeta, transferencia o efectivo):
   * el importe comercial y su base/impuesto. Misma planificación que request; no mueve caja ni stock.
   */
  async quote(input: Pick<RequestSaleRefundInput, 'saleReference' | 'scope' | 'items' | 'defaultDisposition'>) {
    return this.repository.read(async work => {
      const sale = await work.loadSale(token(input.saleReference, 'Referencia de venta'))

      validateSale(sale)
      const existing = await work.listSaleRefunds(sale.id)
      const plan = planRefund(input as RequestSaleRefundInput, sale, existing)

      return { amountMinor: plan.total.toString(), taxes: taxPortions(plan.lines.map(line => line.tax)) }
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
      const { cashMinor: cash, amountMinor } = cashPortion(sale, existing, plan.total)(unit)

      return { amountMinor: plan.total.toString(), cashMinor: cash.toString(), roundingMinor: (cash - amountMinor).toString(),
        electronicMinor: (plan.total - amountMinor).toString(),
        representable: cash % unit === 0n, taxes: taxPortions(plan.lines.map(line => line.tax)) }
    })
  }

  /**
   * Cajas no cerradas del comercio para entregar el efectivo de esta devolución, con la misma planificación
   * que quoteCash y la misma regla que settleCash (refundCashIneligibility). El saldo solo se expone al
   * operador de la caja fuera de conteo ciego; si no, solo `sufficient` (y nada en cajas ajenas).
   */
  async cashOptions(input: Pick<RequestSaleRefundInput, 'saleReference' | 'scope' | 'items' | 'defaultDisposition'>,
    enforceBlindCount: boolean): Promise<RefundCashOption[]> {
    return this.repository.read(async work => {
      const sale = await work.loadSale(token(input.saleReference, 'Referencia de venta'))

      validateSale(sale)
      ensure(sale.payment.paymentKind === 'CASH', 'REFUND_WRONG_METHOD', 'La venta original no se cobró en efectivo')
      const existing = await work.listSaleRefunds(sale.id)
      const plan = planRefund(input as RequestSaleRefundInput, sale, existing)
      const cashOf = cashPortion(sale, existing, plan.total)

      return (await work.listActiveCashSessions()).map(session => {
        const cash = cashOf(session.unitMinor).cashMinor
        const owner = session.openedBy === this.actor.id
        const reason = refundCashIneligibility(session, this.actor.id,
          { amountMinor: cash, unitMinor: session.unitMinor, expectedBalanceMinor: session.expectedBalanceMinor })
        const known = session.status === 'OPEN' && owner
        const reveal = known && revealRefundCashBalance(owner, session.blindCountRequired, enforceBlindCount)

        return {
          sessionId: session.id, registerId: session.registerId, registerName: session.registerName,
          eligible: reason === null, reason, cashMinor: cash.toString(),
          sufficient: known ? cash <= session.expectedBalanceMinor : null,
          expectedBalanceMinor: reveal ? session.expectedBalanceMinor.toString() : null,
          balanceAfterMinor: reveal ? (session.expectedBalanceMinor - cash).toString() : null
        }
      })
    })
  }

  /**
   * Estado de una devolución por su llave: solo para quien la pidió o quien puede aprobar devoluciones.
   * R2: transacción de escritura con lockSale (el mismo candado que request) ANTES de leer: si un request de
   * esa venta sigue en curso, se espera a que confirme o revierta; una lectura sin candado devolvería null y el
   * operador reenviaría con llave nueva (devolución duplicada). La devolución debe ser de esa venta; si no, null.
   */
  async findByKey(idempotencyKey: string, saleReference: string, canApprove: boolean): Promise<StoredRefund | null> {
    const key = token(idempotencyKey, 'Clave de idempotencia')
    const reference = token(saleReference, 'Referencia de venta')

    return this.repository.transaction(async work => {
      await work.lockSale(reference)
      const refund = await work.findByKey(key)

      return refund && refund.saleReference === reference && (refund.requestedBy === this.actor.id || canApprove) ? refund : null
    })
  }

  /**
   * R-01: devoluciones externas pendientes del comercio con su antigüedad. Solo lectura: no vencen, no se confirman
   * ni se reconoce un pasivo automáticamente (no hay regla aprobada); sirven para encontrarlas y atenderlas.
   */
  async pending(limit = 100): Promise<Array<PendingRefundSummary & { ageDays: number }>> {
    const bounded = Math.min(Math.max(Number.isInteger(limit) ? limit : 100, 1), 500)
    const at = Date.parse(now())

    return this.repository.read(async work => (await work.listPendingRefunds(bounded))
      .map(item => ({ ...item, ageDays: Math.max(0, Math.floor((at - Date.parse(item.requestedAt)) / 86_400_000)) })))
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
    const fields = { ...identity, saleReference: reference, reason, idempotencyKey: key }
    // Se guarda el canónico; el legado (JSON.stringify tal cual llegó) sigue valiendo para llaves ya persistidas.
    const hashValue = hash({ input: requestIdentity(fields), actor: this.actor.id })
    const legacyHash = hash({ input: fields, actor: this.actor.id })

    return this.repository.transaction(async work => {
      // Locks the order header before reading refund totals, serializing competing refunds.
      await work.lockSale(reference)
      const previous = await work.findByKey(key)

      if (previous) {
        ensure(previous.requestHash === hashValue || previous.requestHash === legacyHash, 'REFUND_IDEMPOTENCY_CONFLICT', 'Esta clave corresponde a otra devolución')

        return previous
      }
      // FV-01: la cancelación dueña de esta clave fue descartada mientras la solicitud estaba en curso: no se paga.
      ensure(!(await work.refundKeyDiscarded?.(key)), 'REFUND_CANCELLATION_DISCARDED',
        'La cancelación que originó esta devolución fue descartada por un supervisor. Inicia una nueva.')
      const sale = await work.loadSale(reference)

      validateSale(sale)
      const existing = await work.listSaleRefunds(sale.id)

      // Only one in-flight external refund per sale; prevents unstable extra restock ordering.
      ensure(!blockingPendingRefund(existing), 'REFUND_PENDING_EXISTS',
        'Confirma o cancela la devolución externa pendiente antes de iniciar otra')
      const plan = planRefund(input, sale, existing)
      const at = now()
      const planned = isMixed(sale) ? await this.legsOf(work, sale, existing, plan.total, input.cashSessionId) : null
      const cashLeg = planned?.find(({ payment }) => payment.paymentKind === 'CASH')
      const immediate = planned ? planned.every(({ payment }) => payment.paymentKind === 'CASH') : sale.payment.paymentKind === 'CASH'

      if (planned) ensure(expected === null || expected === (cashLeg?.settlementMinor ?? 0n), 'REFUND_CASH_CHANGED',
        'El efectivo a entregar cambió desde la revisión. Vuelve a revisar la devolución')
      // Lo electrónico se devuelve entre la solicitud y la confirmación: la caja debe poder entregar su parte desde ahora.
      if (cashLeg && !immediate) await work.assertCashDelivery(token(input.cashSessionId, 'Sesión de caja'), this.actor.id, cashLeg.settlementMinor)
      const refund: SaleRefund = {
        id: randomUUID(), idStore: this.actor.storeId, saleId: sale.id,
        originalPaymentId: (planned?.[0]?.payment ?? sale.payment).id, saleReference: reference,
        cashSessionId: (planned ? cashLeg !== undefined : sale.payment.paymentKind === 'CASH') ? token(input.cashSessionId, 'Sesión de caja') : null,
        scope: input.scope,
        status: immediate ? 'COMPLETED' : 'PENDING_EXTERNAL',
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
      const legs = planned?.map((leg): SaleRefundLeg => ({ id: randomUUID(), idStore: this.actor.storeId, refundId: refund.id, originalPaymentId: leg.payment.id,
        paymentKind: leg.payment.paymentKind, position: leg.position, amountMinor: leg.amountMinor.toString(), settlementMinor: leg.settlementMinor.toString(), paymentId: null }))

      await work.insertRefund(refund, items, legs)
      if (refund.status === 'COMPLETED') {
        // Cash leaves this active session exactly once, as a REFUND_CASH movement.
        // Lo entregado debe ser lo que el cajero vio en la cotización (otra devolución o un cambio de turno lo alteran).
        const physicalOf = physicalCash(sale, existing, total)
        // D7: inventario ANTES que la caja, el mismo orden de la venta (productos → sesión). Al revés, cobrar y
        // devolver el mismo producto en la misma caja se esperan en cruz (40P01 en PostgreSQL).
        const restocked = items.filter(item => item.disposition === 'RESTOCK')

        await work.lockInventory(restocked.map(item => byId.get(item.shoppingCartId)!))
        const paymentId = legs ? await work.settleLegs(refund, sale.payments!, legs, this.actor.id, null) : await work.settleCash(refund, sale.payment, this.actor.id, (unit: bigint) => {
          const cash = physicalOf ? physicalOf(unit) : total

          ensure(expected === null || cash === expected, 'REFUND_CASH_CHANGED', 'El efectivo a entregar cambió desde la revisión. Vuelve a revisar la devolución')

          return cash
        })

        await assertRestockable(work, restocked.map(item => ({ sold: byId.get(item.shoppingCartId)!,
          quantity: item.quantity, previous: previousByLine.get(item.shoppingCartId)! })))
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

  /** Reparto de una venta mixta; la moneda mínima solo se conoce con la caja que entrega el efectivo. */
  private async legsOf(work: RefundWork, sale: RefundSaleSnapshot, existing: readonly StoredRefund[], total: bigint, cashSessionId: string | null | undefined) {
    const legs = planLegs(sale, existing, total, null)

    ensure(legs.length > 0, 'REFUND_AMOUNT', 'La devolución no tiene importe por devolver')
    if (!legs.some(({ payment }) => payment.paymentKind === 'CASH')) return legs

    return planLegs(sale, existing, total, await work.cashUnit(token(cashSessionId, 'Sesión de caja')))
  }

  async confirmExternal(input: ConfirmExternalSaleRefundInput): Promise<StoredRefund> {
    const refundId = token(input.refundId, 'Devolución')
    const key = token(input.idempotencyKey, 'Clave de confirmación')
    // Opcional: no toda transferencia o datáfono entrega comprobante; vacío se guarda null.
    const externalReference = optionalToken(input.externalReference, 'Comprobante externo', 200)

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
      // Explicit two-person rule; SUPERADMIN (store owner) is exempt, and an opt-in development flag disables it.
      ensure(refund.requestedBy !== this.actor.id || isSuperAdmin(this.actor) ||
        (process.env.NODE_ENV !== 'production' && posEnv('REFUNDS_ALLOW_SELF_CONFIRMATION') === 'true'),
        'REFUND_SECOND_APPROVER_REQUIRED', 'Otro supervisor debe confirmar el desembolso externo')
      const sale = await work.loadSale(refund.saleReference)

      validateSale(sale)
      ensure(refund.legs?.length || sale.payment.paymentKind !== 'CASH', 'REFUND_INVALID_STATE', 'El efectivo se confirma al entregar el dinero')
      // Prior reserved qty excludes this refund so the extra-restock proportion is stable.
      const all = await work.listSaleRefunds(sale.id)
      const earlier = summarize(all.filter(r => r.id !== refundId))
      const byId = new Map(sale.lines.map(line => [line.lineId, line]))
      const restock = refund.items.filter(item => item.disposition === 'RESTOCK').map(item => {
        const sold = byId.get(item.shoppingCartId)

        ensure(sold, 'REFUND_LINE_NOT_FOUND', 'La línea vendida desapareció')

        return { item, sold }
      })

      // D7: mismo orden que request y la venta: inventario antes de registrar el pago.
      await work.lockInventory(restock.map(entry => entry.sold))
      const paymentId = refund.legs?.length ? await work.settleLegs(refund, sale.payments ?? [sale.payment], refund.legs, this.actor.id, externalReference)
        : await work.settleExternal(refund, sale.payment, this.actor.id, externalReference)

      await assertRestockable(work, restock.map(({ item, sold }) => ({ sold, quantity: item.quantity, previous: earlier.get(sold.lineId) ?? 0 })))
      for (const { item, sold } of restock) await work.restoreStock(refund, sold, item, earlier.get(sold.lineId) ?? 0)
      await work.markCompleted(refund.id, { paymentId, confirmedBy: this.actor.id, confirmedAt: now(),
        externalReference, confirmationKey: key, confirmationHash: hashed })
      // Como settleCash: el reintegro cambia inventario y el front debe refrescar el catálogo.
      if (refund.items.some(item => item.disposition === 'RESTOCK')) work.markCatalogChanged()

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
