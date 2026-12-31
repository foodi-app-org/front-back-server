import { randomUUID } from 'node:crypto'

import { paymentCorrectionEntry } from '@modules/accounting/domain/posting-rules'
import {
 type Actor, fingerprint, isSuperAdmin
} from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashSession } from '@modules/cash_management/domain/entities/cash.entity'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { policyOf } from '@modules/cash_management/domain/services/cash-state'
import type { SalePayment } from '@modules/payments/domain/entities/sale-payment.entity'
import { withCorrection } from '@modules/payments/domain/services/payment-correction'
import { formatPesos } from '@modules/payments/domain/services/sale-cash-rounding'
import {
 assertRestockable, blockOf, physicalCash, planRefund, taxVersioned, validateSale
} from '@modules/sales_refunds/application/use-cases/manage-sale-refunds.usecase'
import type { SaleRefund, SaleRefundItem } from '@modules/sales_refunds/domain/refund.entity'
import { RefundError } from '@modules/sales_refunds/domain/refund-math'
import type { RefundSaleSnapshot } from '@modules/sales_refunds/domain/repositories/sale-refunds.repository'

import type {
 CorrectionsRepository, CorrectionWork, OwnerVerifier, PaymentMethod, SoldSale, UnitRef
} from '../../domain/correction-work'
import {
  APPROVAL_TTL_MS, type ContentDraft, CORRECTION_MAX_AGE_DAYS, CORRECTION_MAX_PER_SALE, CORRECTION_REASONS, type CorrectionDraft, CorrectionError, type CorrectionQuote, type CorrectionReason,
  type CorrectionStatus, countExplains, drawerCovers, ensure, nextReference, normalizeDraft, type Notice, type PaymentDraft, requestExpired, type SaleCorrection, type SideView
} from '../../domain/sale-correction'
import {
 netCost, recipeProblem, returnedCosts
} from '../../domain/sale-costs'
import {
 buildVersion, cashFor, courtesyUnitTaxes, describeChanges, isAllCourtesy, type LineSplit, linesView, priceVersion, sameContent, sameInventory, unavailableUnits, type VersionLine
} from './content-plan'

/** El carrito de la versión nueva antepone «C-» a la referencia, y su columna admite 100. */
const MAX_REFERENCE = 98
const DAY_MS = 86_400_000
const WALLET_DESTINATION = 'Este medio solo se cobra con el QR del comercio: no se puede dar por pagado en una corrección'
const WALLET_REFERENCE = 'Esa referencia ya se usó en un pago confirmado por Nequi. Verifica el movimiento en la cuenta del comercio'
const unitsOf = (lines: ReadonlyArray<{ productId: string, extras: ReadonlyArray<{ extraId: string }> }>): UnitRef[] =>
  lines.flatMap(({ productId, extras }) => [{ unitType: 'PRODUCT' as const, unitId: productId }, ...extras.map(({ extraId }) => ({ unitType: 'EXTRA' as const, unitId: extraId }))])
const abs = (value: bigint): bigint => value < 0n ? -value : value

interface Context { sale: SoldSale, payment: SalePayment, original: CashSession, current: CashSession, blockers: Notice[], warnings: Notice[], superseded: boolean }
interface PaymentPlan { kind: 'PAYMENT', quote: CorrectionQuote, context: Context, method: PaymentMethod, settledMinor: bigint, cashDeltaMinor: bigint, externalReference: string | null }
interface ContentPlan {
  kind: 'CONTENT', quote: CorrectionQuote, context: Context, method: PaymentMethod, refundSale: RefundSaleSnapshot, lines: VersionLine[], splits: LineSplit[]
  netMinor: bigint, settledMinor: bigint, refundCashMinor: bigint, rounding: ContentDraft['rounding'], discount: ContentDraft['discount'], externalReference: string | null
}
type Plan = PaymentPlan | ContentPlan
type Author = { id: string, reason: string }
/** Lo que deja una corrección aplicada. */
type Outcome = Partial<SaleCorrection> & { profitDeltaMinor: string | null, inventory: CorrectionQuote['inventory'] }

export interface CorrectionInput { saleReference: string, cashSessionId: string, draft: unknown }

/**
 * Corrección de ventas ya cobradas. Para quien la usa es «editar la venta»; por dentro la original no se toca:
 *   - Medio de pago: se reemplaza el cobro y un asiento mueve el valor entre cuentas.
 *   - Contenido: se devuelve la original y se registra una versión nueva en la misma transacción. Del cajón solo sale o
 *     entra la diferencia.
 * La pide quien tiene la caja, la autoriza el propietario con su clave o con Google y queda en una bitácora que no se puede cambiar.
 */
export class ManageSaleCorrectionsUseCase {
  constructor (
    private readonly repository: CorrectionsRepository, private readonly actor: Actor, private readonly verifyOwner: OwnerVerifier,
    private readonly options: { revealBalance: (session: CashSession) => boolean, now?: () => Date } = { revealBalance: () => false }
  ) {
    ensure(repository.idStore === actor.storeId && Boolean(actor.id), 'CORRECTION_FORBIDDEN', 'Comercio u operador inválido')
  }

  private now (): Date { return this.options.now?.() ?? new Date() }

  /** Venta, cobro y caja listos para armar una corrección en pantalla. */
  async open (reference: string) {
    return await this.repository.read(async work => {
      const sale = await work.sale(String(reference ?? '').trim())

      ensure(sale, 'CORRECTION_SALE_NOT_FOUND', 'No encontramos esa venta')
      const collections = (await work.payments(sale.saleId)).filter(p => p.direction === 'COLLECTION' && p.status === 'CONFIRMED')
      const payment = collections.length === 1 ? collections[0] : null
      const original = payment ? await work.session(payment.sessionId) : null
      const open = await work.openOf(sale.saleId)
      const methods: Array<PaymentMethod & { rejection: string | null }> = []

      for (const method of original ? await work.methods() : []) {
        if (method.payId === payment?.payId) continue
        const { verifiedMethod } = await work.walletFacts({ payId: method.payId, saleIds: [], reference: null })

        methods.push({ ...method, rejection: verifiedMethod ? WALLET_DESTINATION : await work.methodRejection(original!.id, method.payId) })
      }

      return {
        sale, payment, methods, catalog: await work.catalogStatus(unitsOf(sale.lines)),
        ownSessions: (await work.refunds.listActiveCashSessions()).filter(session => session.status === 'OPEN' && session.openedBy === this.actor.id).map(session => ({ id: session.id, registerName: session.registerName ?? 'Caja' })),
        originalSession: original ? { id: original.id, status: original.status, registerName: await work.registerName(original.registerId), mine: original.openedBy === this.actor.id } : null,
        open: this.expired(open) ? null : open, versions: await work.versions(sale.saleId)
      }
    })
  }

  /** Vista previa. Sin impedimentos, ejecuta la corrección completa y la revierte: lo que muestra es lo que pasará. */
  async quote (input: CorrectionInput): Promise<{ quote: CorrectionQuote, hash: string }> {
    const { quote, hash } = await this.rehearse(input, normalizeDraft(input.draft))

    return { quote, hash }
  }

  private async rehearse (input: CorrectionInput, draft: CorrectionDraft) {
    return await this.repository.rehearse(async work => {
      const plan = await this.plan(work, input, draft)

      if (!plan.quote.blockers.length) {
        try {
          const { profitDeltaMinor, inventory } = await this.execute(work, plan, { id: randomUUID(), reason: 'Vista previa' })

          Object.assign(plan.quote, { profitDeltaMinor, inventory })
        } catch (error) {
          if (!(error instanceof CorrectionError || error instanceof CashError || error instanceof RefundError)) throw error
          plan.quote.blockers.push({ code: error.code, message: error.message })
        }
      }

      const { sale, payment, original, current } = plan.context

      return {
        quote: plan.quote, hash: this.hash(draft, plan), saleId: sale.saleId, reference: sale.reference, originalSessionId: original.id, sessionId: current.id, originalPaymentId: payment.id,
        soldBy: await this.soldBy(work, sale.saleId, payment.actorId)
      }
    })
  }

  async request (input: CorrectionInput & { reasonCode: string, reason: string, idempotencyKey: string, quoteHash: string }): Promise<SaleCorrection> {
    const draft = normalizeDraft(input.draft)
    const reason = String(input.reason ?? '').trim()

    ensure(Object.prototype.hasOwnProperty.call(CORRECTION_REASONS, input.reasonCode), 'CORRECTION_INVALID_INPUT', 'Elige el motivo')
    ensure(reason.length >= 5 && reason.length <= 1000, 'CORRECTION_REASON_REQUIRED', 'Explica qué pasó (mínimo 5 letras)')
    ensure(/^[\w.:-]{8,100}$/.test(String(input.idempotencyKey)), 'CORRECTION_INVALID_INPUT', 'Clave de solicitud inválida')

    // Lo que se guarda, y verá quien autoriza, es el ensayo completo: con su efecto en inventario y ganancia.
    const { quote, hash, reference, ...documents } = await this.rehearse(input, draft)

    return await this.repository.transaction(async work => {
      await work.refunds.lockSale(reference)
      const repeated = await work.findByKey(input.idempotencyKey)

      if (repeated) {
        ensure(repeated.requestedBy === this.actor.id && repeated.quoteHash === input.quoteHash, 'CORRECTION_IDEMPOTENCY_CONFLICT', 'Esa clave pertenece a otra corrección')

        return repeated
      }
      const [blocker] = quote.blockers

      if (blocker) throw new CorrectionError(blocker.code, blocker.message)
      // Si algo cambia entre el ensayo y esta escritura, lo detecta `apply`, que vuelve a planear y compara la huella.
      ensure(hash === input.quoteHash, 'CORRECTION_CHANGED', 'La venta o la caja cambiaron desde la vista previa. Revísala otra vez')
      await this.replaceOpen(work, documents.saleId)
      const correction: SaleCorrection = {
        id: randomUUID(), idStore: this.actor.storeId, saleReference: reference, kind: draft.kind, status: 'REQUESTED', ...documents,
        draft, quote, quoteHash: input.quoteHash, reasonCode: input.reasonCode as CorrectionReason, reason, requestedBy: this.actor.id, requestedAt: this.now().toISOString(),
        approvedBy: null, approvedAt: null, approvalExpiresAt: null, rejectedBy: null, rejectedAt: null, rejectReason: null, appliedBy: null, appliedAt: null,
        newPaymentId: null, refundId: null, resultSaleId: null, resultReference: null, cashDeltaMinor: null, countExplainedMinor: null, idempotencyKey: input.idempotencyKey
      }

      await work.insert(correction)
      await work.record(correction.id, 'REQUESTED', this.actor.id, { quoteHash: input.quoteHash })

      return correction
    })
  }

  /** Solo el propietario, con su clave o con Google, y sobre exactamente lo que vio. La clave sirve en su equipo o en el del cajero; Google, solo desde su sesión. */
  async approve (input: { id: string, quoteHash: string, login?: string | null, password?: string | null, identityProof?: string | null }): Promise<SaleCorrection> {
    const { userId: owner, method } = await this.verifyOwner({
      login: input.login?.trim() || null, password: input.password ?? null, identityProof: input.identityProof ?? null,
      resource: `${input.id}:${input.quoteHash}`, storeId: this.actor.storeId, sessionUserId: this.actor.id
    })

    return await this.repository.transaction(async work => {
      const correction = await this.locked(work, input.id)

      ensure(correction.quoteHash === input.quoteHash, 'CORRECTION_CHANGED', 'La solicitud cambió. Revísala otra vez antes de autorizar')
      const at = this.now()

      ensure(!requestExpired(correction, at), 'CORRECTION_REQUEST_EXPIRED', 'La solicitud venció. Pide una nueva')
      ensure(await work.transition(correction.id, ['REQUESTED', 'APPROVED'], {
        status: 'APPROVED', approvedBy: owner, approvedAt: at.toISOString(), approvalExpiresAt: new Date(at.getTime() + APPROVAL_TTL_MS).toISOString()
      }), 'CORRECTION_STATE', 'Esta corrección ya se resolvió')
      await work.record(correction.id, 'APPROVED', owner, { quoteHash: input.quoteHash, fromSessionOf: this.actor.id, method })

      return (await work.get(correction.id))!
    })
  }

  async reject (input: { id: string, reason: string }): Promise<SaleCorrection> {
    const reason = String(input.reason ?? '').trim()

    ensure(reason.length > 0 && reason.length <= 500, 'CORRECTION_REASON_REQUIRED', 'Indica por qué se descarta')

    return await this.repository.transaction(async work => {
      const correction = await this.locked(work, input.id)

      ensure(isSuperAdmin(this.actor) || correction.requestedBy === this.actor.id, 'CORRECTION_FORBIDDEN', 'Solo el propietario o quien la pidió puede descartarla')
      await this.discard(work, correction, reason)

      return (await work.get(correction.id))!
    })
  }

  /** Ejecuta lo autorizado. Repetir la llamada devuelve el mismo resultado: nunca se aplica dos veces. */
  async apply (input: { id: string, moneyConfirmed: boolean }): Promise<SaleCorrection> {
    return await this.repository.transaction(async work => {
      const found = await work.get(input.id)

      ensure(found, 'CORRECTION_NOT_FOUND', 'No encontramos esa corrección')
      await work.refunds.lockSale(found.saleReference)
      const correction = await this.locked(work, input.id)

      ensure(correction.requestedBy === this.actor.id, 'CORRECTION_FORBIDDEN', 'La aplica quien la pidió, con su caja')
      if (correction.status === 'APPLIED') return correction
      ensure(correction.status === 'APPROVED' && correction.approvedBy, 'CORRECTION_NOT_APPROVED', 'Falta la autorización del propietario')
      ensure(Date.parse(correction.approvalExpiresAt!) > this.now().getTime(), 'CORRECTION_APPROVAL_EXPIRED', 'La autorización venció. Pide que la confirmen otra vez')
      const plan = await this.unblocked(work, { saleReference: correction.saleReference, cashSessionId: correction.sessionId }, correction.draft)

      ensure(this.hash(correction.draft, plan) === correction.quoteHash, 'CORRECTION_CHANGED', 'La venta o la caja cambiaron desde que se autorizó. Descártala y pide una nueva')
      ensure(plan.quote.customerDeltaMinor === '0' || input.moneyConfirmed === true, 'CORRECTION_MONEY_CONFIRMATION', 'Confirma que ya cobraste o devolviste la diferencia')
      const { profitDeltaMinor: _profit, inventory, ...outcome } = await this.execute(work, plan, correction)

      // La huella no incluye el inventario: una receta o un control de inventario editados después de pedirla moverían otra cosa.
      ensure(sameInventory(correction.quote.inventory, inventory), 'CORRECTION_CHANGED', 'El inventario que se movería ya no es el que se autorizó: cambió una receta o el control de inventario de un producto. Descártala y pide una nueva')

      ensure(await work.transition(correction.id, ['APPROVED'], { ...outcome, status: 'APPLIED', appliedBy: this.actor.id, appliedAt: this.now().toISOString() }),
        'CORRECTION_STATE', 'Esta corrección ya se resolvió')
      await work.record(correction.id, 'APPLIED', this.actor.id, { approvedBy: correction.approvedBy, resultReference: outcome.resultReference ?? null, cashDeltaMinor: outcome.cashDeltaMinor ?? null })

      return (await work.get(correction.id))!
    })
  }

  /** El propietario y quien aprueba devoluciones ven todas; los demás, las suyas. */
  async list (filter: { saleReference?: string | null, status?: CorrectionStatus | null, open?: boolean | null, limit?: number | null }): Promise<SaleCorrection[]> {
    const everyone = isSuperAdmin(this.actor) || this.actor.rbac?.permissions.refunds?.includes('approve') === true

    return await this.repository.read(async work => await work.list({ ...filter, limit: Math.min(Math.max(filter.limit ?? 50, 1), 200), requestedBy: everyone ? null : this.actor.id }))
  }

  private expired (correction: SaleCorrection | null): boolean { return correction !== null && requestExpired(correction, this.now()) }

  private async soldBy (work: CorrectionWork, saleId: string, collector: string): Promise<string> {
    return (await work.versions(saleId)).find(version => version.resultSaleId === saleId)?.soldBy ?? collector
  }

  private async locked (work: CorrectionWork, id: string): Promise<SaleCorrection> {
    const correction = await work.lock(id)

    ensure(correction, 'CORRECTION_NOT_FOUND', 'No encontramos esa corrección')

    return correction
  }

  private async discard (work: CorrectionWork, correction: SaleCorrection, reason: string): Promise<void> {
    ensure(await work.transition(correction.id, ['REQUESTED', 'APPROVED'], { status: 'REJECTED', rejectedBy: this.actor.id, rejectedAt: this.now().toISOString(), rejectReason: reason }),
      'CORRECTION_STATE', 'Esta corrección ya se resolvió')
    await work.record(correction.id, 'REJECTED', this.actor.id, { reason })
  }

  /** Una corrección en curso por venta. La propia o una vencida se reemplaza; la de otra persona no. */
  private async replaceOpen (work: CorrectionWork, saleId: string): Promise<void> {
    const open = await work.openOf(saleId)

    if (!open) return
    ensure(this.expired(open) || open.requestedBy === this.actor.id || isSuperAdmin(this.actor), 'CORRECTION_IN_PROGRESS', 'Otra persona ya pidió corregir esta venta. Espera a que se resuelva')
    await this.discard(work, open, 'Reemplazada por una solicitud nueva')
  }

  private hash (draft: CorrectionDraft, plan: Plan): string {
    const { before, after, settlement, cashDeltaMinor, customerDeltaMinor, changes, fiscal } = plan.quote

    // La referencia del pago no cambia lo que se hace: queda guardada en la solicitud, que nadie puede modificar.
    return fingerprint({ draft: { ...draft, externalReference: null }, saleId: plan.context.sale.saleId, paymentId: plan.context.payment.id, sessionId: plan.context.current.id, before, after, settlement, cashDeltaMinor, customerDeltaMinor, changes, fiscal: fiscal?.code ?? null })
  }

  // ---------------------------------------------------------------- Plan

  private async plan (work: CorrectionWork, input: Pick<CorrectionInput, 'saleReference' | 'cashSessionId'>, draft: CorrectionDraft): Promise<Plan> {
    // Mismo orden que una venta y una devolución: catálogo y después cajas. Al revés se esperarían en cruz.
    if (draft.kind === 'CONTENT') await this.lockUnits(work, input.saleReference, draft)
    const context = await this.context(work, input)

    return draft.kind === 'PAYMENT' ? await this.planPayment(work, context, draft) : await this.planContent(work, context, draft)
  }

  private async lockUnits (work: CorrectionWork, reference: string, draft: ContentDraft): Promise<void> {
    const sale = await work.sale(String(reference ?? '').trim())

    ensure(sale, 'CORRECTION_SALE_NOT_FOUND', 'No encontramos esa venta')
    const products = [...new Set([...sale.lines, ...draft.added].map(line => line.productId))]
    const ingredients: string[] = []

    for (const productId of products) ingredients.push(...(await work.ingredients(productId, 1) ?? []).map(ingredient => ingredient.ingredientId))
    await work.lockCatalog([...new Set([...products, ...ingredients])], [...new Set([...sale.lines, ...draft.kept, ...draft.added].flatMap(line => line.extras.map(extra => extra.extraId)))])
  }

  private async unblocked (work: CorrectionWork, input: Pick<CorrectionInput, 'saleReference' | 'cashSessionId'>, draft: CorrectionDraft): Promise<Plan> {
    const plan = await this.plan(work, input, draft)
    const [blocker] = plan.quote.blockers

    if (blocker) throw new CorrectionError(blocker.code, blocker.message)

    return plan
  }

  /** Lo que vale para cualquier corrección: la venta se puede corregir y quien la hace tiene una caja abierta. */
  private async context (work: CorrectionWork, input: Pick<CorrectionInput, 'saleReference' | 'cashSessionId'>): Promise<Context> {
    const sale = await work.sale(String(input.saleReference ?? '').trim())

    ensure(sale, 'CORRECTION_SALE_NOT_FOUND', 'No encontramos esa venta')
    const collections = (await work.payments(sale.saleId)).filter(p => p.direction === 'COLLECTION' && p.status === 'CONFIRMED')

    ensure(collections.length <= 1, 'CORRECTION_PAYMENT_UNSUPPORTED', 'Esta venta se pagó con varios medios y no se puede corregir. Haz una devolución y registra la venta de nuevo')
    ensure(collections.length === 1, 'CORRECTION_PAYMENT_UNSUPPORTED', 'Esta venta no tiene un único cobro confirmado y no se puede corregir')
    const [payment] = collections

    ensure(input.cashSessionId, 'CORRECTION_SESSION_REQUIRED', 'Abre tu caja para corregir una venta')
    // Mismo orden en toda transacción: dos correcciones cruzadas entre dos cajas no se esperan entre sí.
    const sessions = new Map<string, CashSession | null>()

    for (const id of [...new Set([payment.sessionId, input.cashSessionId])].sort()) sessions.set(id, await work.session(id, true))
    const original = sessions.get(payment.sessionId)
    const current = sessions.get(input.cashSessionId)

    ensure(original, 'CORRECTION_SESSION_NOT_FOUND', 'No encontramos la caja en la que se cobró')
    ensure(current, 'CORRECTION_SESSION_NOT_FOUND', 'No encontramos tu caja')
    const blockers: Notice[] = []
    const block = (condition: boolean, code: string, message: string): void => { if (condition) blockers.push({ code, message }) }
    const refunds = (await work.refunds.listSaleRefunds(sale.saleId)).filter(refund => refund.status !== 'CANCELLED')
    const versions = await work.versions(sale.saleId)
    const version = versions.find(correction => correction.saleId === sale.saleId && correction.kind === 'CONTENT')

    block(current.status !== 'OPEN', 'CORRECTION_SESSION_CLOSED', 'Tu caja no está abierta. Abre una para poder corregir la venta')
    block(current.openedBy !== this.actor.id, 'CORRECTION_SESSION_OWNER', 'Esa caja la abrió otra persona. Usa la tuya')
    block(Boolean(version), 'CORRECTION_SUPERSEDED', `Esta venta ya se corrigió: la versión vigente es ${version?.resultReference ?? 'otra'}`)
    block(!version && refunds.length > 0, 'CORRECTION_HAS_REFUNDS', 'Esta venta tiene devoluciones. Continúa desde Devoluciones')
    block(await work.hasActiveCancellation(sale.saleId), 'CORRECTION_CANCELLED', 'Esta venta tiene una cancelación')
    block(this.now().getTime() - sale.createdAt.getTime() > CORRECTION_MAX_AGE_DAYS * DAY_MS, 'CORRECTION_TOO_OLD', `Solo se corrigen ventas de los últimos ${CORRECTION_MAX_AGE_DAYS} días`)
    block(versions.length >= CORRECTION_MAX_PER_SALE, 'CORRECTION_LIMIT', `Esta venta ya se corrigió ${CORRECTION_MAX_PER_SALE} veces. Revísala con tu contador`)

    return { sale, payment, original, current, blockers, warnings: [], superseded: Boolean(version) }
  }

  private async planPayment (work: CorrectionWork, context: Context, draft: PaymentDraft): Promise<PaymentPlan> {
    const { sale, payment, original, current, blockers, warnings } = context
    const method = await work.method(draft.methodId)

    ensure(method, 'CORRECTION_METHOD_NOT_FOUND', 'Ese medio de pago no existe o está inactivo')
    const block = (condition: boolean, code: string, message: string): void => { if (condition) blockers.push({ code, message }) }
    const applied = BigInt(payment.amountAppliedMinor)
    const closed = original.status === 'CLOSED'
    const registerName = await work.registerName(original.registerId)

    block(applied === 0n, 'CORRECTION_ZERO_SALE', 'Esta venta no tuvo cobro: no hay medio de pago que corregir')
    block(method.payId === payment.payId, 'CORRECTION_NO_CHANGES', 'La venta ya tiene ese medio de pago')
    block(method.payId !== payment.payId && method.kind === 'CASH' && payment.paymentKind === 'CASH', 'CORRECTION_SAME_CASH', 'Los dos medios son efectivo: la caja y la contabilidad no cambiarían')
    block(!closed && original.status !== 'OPEN', 'CORRECTION_SESSION_COUNTING', `La caja «${registerName}» está cerrando. Espera a que termine el conteo`)
    block(original.status === 'OPEN' && current.id !== original.id && !isSuperAdmin(this.actor), 'CORRECTION_ORIGINAL_SESSION', `La caja «${registerName}», donde se cobró, sigue abierta: el cambio se hace desde ella`)
    block(await work.methodRejection(original.id, method.payId) !== null, 'CORRECTION_METHOD_NOT_ENABLED', `«${method.name}» no estaba habilitado en la caja «${registerName}» en ese turno`)
    const wallet = await this.walletFacts(work, sale, method.payId, method.kind === 'CASH' ? null : draft.externalReference)

    block(wallet.verifiedMethod && method.payId !== payment.payId, 'CORRECTION_WALLET_UNVERIFIED', WALLET_DESTINATION)
    block(wallet.collected, 'CORRECTION_WALLET_CONFIRMED', 'Nequi confirmó el pago de esta venta: su medio de pago no se puede cambiar. Para devolver el dinero usa una devolución')
    block(wallet.referenceUsed, 'CORRECTION_WALLET_REFERENCE_USED', WALLET_REFERENCE)
    const cash = method.kind === 'CASH' ? cashFor(applied, BigInt(policyOf(original).rounding.unitMinor), draft.rounding) : { settledMinor: applied, options: null }

    block(cash.settledMinor === null, 'CORRECTION_ROUNDING_REQUIRED', 'Ese valor no se puede pagar exacto en efectivo. Indica cuánto se recibió')
    const settled = cash.settledMinor ?? applied
    const cashDelta = (method.kind === 'CASH' ? settled : 0n) - (payment.paymentKind === 'CASH' ? BigInt(payment.settlementAmountMinor) : 0n)

    if (cashDelta !== 0n && closed && !blockers.length) {
      const explains = countExplains({ varianceMinor: BigInt(original.varianceMinor ?? '0'), explainedMinor: await work.countExplained(original.id) }, cashDelta)

      block(!explains, 'CORRECTION_COUNT_CONTRADICTS', cashDelta < 0n
        ? `Ese turno ya cerró y su conteo no muestra un faltante de ${formatPesos(abs(cashDelta))}: el efectivo sí estaba. Revisa la venta antes de cambiarla`
        : `Ese turno ya cerró y su conteo no muestra un sobrante de ${formatPesos(cashDelta)}: ese efectivo no estaba. Revisa la venta antes de cambiarla`)
    } else if (cashDelta !== 0n && original.status === 'OPEN') this.checkDrawer(context, original, cashDelta)
    // Cambiar efectivo por otro medio también serviría para tapar un faltante: quien autoriza debe saberlo.
    if (cashDelta < 0n) {
      const cashier = await work.personName(original.openedBy)

      warnings.push({ code: 'CASH_REPLACED', message: closed
        ? BigInt(original.varianceMinor ?? '0') > 0n
          ? `Este cambio deja otra vez sin explicar ${formatPesos(abs(cashDelta))} del sobrante con el que ${cashier} cerró la caja «${registerName}»`
          : `Este cambio explica ${formatPesos(abs(cashDelta))} del faltante con el que ${cashier} cerró la caja «${registerName}». Autoriza solo si comprobaste que ese dinero entró por ${method.name}`
        : `La caja «${registerName}», de ${cashier}, tendrá que entregar ${formatPesos(abs(cashDelta))} menos en su cierre. Autoriza solo si comprobaste que ese dinero entró por ${method.name}` })
    }
    await this.describeProof(work, context, draft.externalReference, cashDelta < 0n)

    const side = (name: string, kind: SideView['paymentKind'], settledMinor: bigint): SideView => ({
      methodName: name, paymentKind: kind, netMinor: sale.netMinor.toString(), taxMinor: sale.taxMinor.toString(), discountMinor: sale.discountMinor.toString(), settledMinor: settledMinor.toString(), lines: linesView(sale.lines)
    })
    const quote: CorrectionQuote = {
      kind: 'PAYMENT', saleId: sale.saleId, saleReference: sale.reference, soldAt: sale.createdAt.toISOString(), originalSession: { id: original.id, registerName, status: original.status }, drawerName: await work.registerName(current.registerId),
      changes: [`Medio de pago: ${payment.methodNameSnapshot} → ${method.name}`],
      settlement: cashDelta === 0n ? 'NON_CASH' : closed ? 'COUNT' : 'ORIGINAL_OPEN',
      before: side(payment.methodNameSnapshot, payment.paymentKind, BigInt(payment.settlementAmountMinor)), after: side(method.name, method.kind, settled),
      differenceMinor: '0', cashDeltaMinor: (closed ? 0n : cashDelta).toString(), customerDeltaMinor: '0', inventory: [], profitDeltaMinor: null,
      fiscal: await this.invoiced(work, sale) ? { code: 'FISCAL_KEPT', message: 'Si el documento electrónico ya se expidió, conserva el medio de pago anterior. Si aún no ha salido, saldrá con el nuevo' } : null,
      roundingOptions: cash.options, warnings, blockers
    }

    return { kind: 'PAYMENT', quote, context, method, settledMinor: settled, cashDeltaMinor: cashDelta, externalReference: method.kind === 'CASH' ? null : draft.externalReference }
  }

  private async planContent (work: CorrectionWork, context: Context, draft: ContentDraft): Promise<ContentPlan> {
    const { sale, payment, original, current, blockers, warnings } = context
    const block = (condition: boolean, code: string, message: string): void => { if (condition) blockers.push({ code, message }) }
    const refundSale = await work.refunds.loadSale(sale.reference)

    validateSale(refundSale)
    const { lines, splits } = await buildVersion(sale, draft, { extras: async (productId, extras) => await work.catalogExtras(productId, extras), line: async line => await work.catalogLine(line) })
    const next = priceVersion(lines, draft.discount)

    blockers.push(...unavailableUnits(lines, await work.catalogStatus(unitsOf(lines))))
    blockers.push(...courtesyUnitTaxes(lines))

    block(sameContent(sale, draft), 'CORRECTION_NO_CHANGES', 'No cambiaste nada de la venta')
    // Regalar lo entregado no es anular: la mercancía sale con su costo y sin ingreso, igual que una venta sin cobro.
    const courtesy = next.netMinor === 0n && isAllCourtesy(lines)
    const invoiced = await this.invoiced(work, sale)

    block(next.netMinor <= 0n && !courtesy, 'CORRECTION_ZERO_TOTAL', 'La venta quedaría en cero por el descuento. Si regalas los productos, márcalos como «Cortesía»; para anularla usa «Cancelar venta»')
    // El motor fiscal no expide documentos en cero: la nota anularía el anterior y no saldría ninguno en su lugar.
    block(courtesy && invoiced, 'CORRECTION_COURTESY_INVOICED', 'Esta venta tiene documento electrónico y no se puede dejar toda en cortesía: no saldría un documento nuevo en su lugar')
    const method = await work.method(payment.payId)

    ensure(method, 'CORRECTION_METHOD_NOT_FOUND', `«${payment.methodNameSnapshot}» está inactivo: actívalo para liquidar la diferencia`)
    // El tipo del cobro quedó congelado: si después lo reclasificaron, la caja se movería por toda la venta y no por la diferencia.
    block(method.kind !== payment.paymentKind, 'CORRECTION_METHOD_RECLASSIFIED', `«${method.name}» cambió de tipo después de esta venta. Corrige primero el medio de pago, o usa una devolución y cobra de nuevo`)
    block(await work.methodRejection(current.id, method.payId) !== null, 'CORRECTION_METHOD_NOT_ENABLED', `«${method.name}» no está habilitado en tu caja: la diferencia se liquida por el mismo medio de la venta`)
    await this.checkRecipes(work, sale, blockers)

    block(nextReference(sale.reference).length > MAX_REFERENCE, 'CORRECTION_REFERENCE_TOO_LONG', 'La referencia de esta venta es demasiado larga para crear otra versión. Usa una devolución y cobra de nuevo')
    block(!context.superseded && await work.referenceTaken(nextReference(sale.reference)), 'CORRECTION_REFERENCE_TAKEN', `Ya existe otra venta con la referencia ${nextReference(sale.reference)}. Usa una devolución y cobra de nuevo`)
    const unit = BigInt(policyOf(current).rounding.unitMinor)
    const isCash = payment.paymentKind === 'CASH'
    const refundTotal = planRefund({ scope: 'FULL_REMAINING', defaultDisposition: 'NO_STOCK' } as never, refundSale, []).total
    const refundCash = isCash ? physicalCash(refundSale, [], refundTotal)?.(unit) ?? refundTotal : refundTotal

    block(isCash && refundCash % unit !== 0n, 'CORRECTION_NOT_REPRESENTABLE', 'Lo cobrado en esta venta no se puede devolver exacto en efectivo. Usa una devolución')
    const cash = isCash && next.netMinor > 0n ? cashFor(next.netMinor, unit, draft.rounding) : { settledMinor: next.netMinor, options: null }

    block(cash.settledMinor === null, 'CORRECTION_ROUNDING_REQUIRED', 'El total nuevo no se puede pagar exacto en efectivo. Elige el redondeo')
    const settled = cash.settledMinor ?? next.netMinor
    const delta = settled - refundCash

    if (delta > 0n && !isCash) {
      const wallet = await this.walletFacts(work, sale, method.payId, draft.externalReference)

      block(wallet.verifiedMethod || wallet.collected, 'CORRECTION_WALLET_UNVERIFIED', `La diferencia de ${formatPesos(delta)} no se puede cobrar por «${method.name}» en una corrección: ese medio exige el QR. Registra lo adicional como otra venta`)
      block(wallet.referenceUsed, 'CORRECTION_WALLET_REFERENCE_USED', WALLET_REFERENCE)
    }
    if (isCash && delta !== 0n && !blockers.length) this.checkDrawer(context, current, delta)
    if (!isCash) await this.describeProof(work, context, draft.externalReference, delta < 0n)
    if (delta > 0n) warnings.push({ code: 'CUSTOMER_PRESENT', message: `El cliente debe pagar ${formatPesos(delta)} más. Si ya se fue, no aumentes la venta: registra lo que se llevó como baja de inventario` })
    if (courtesy && delta < 0n) warnings.push({ code: 'COURTESY_REFUND', message: `Se le devuelven ${formatPesos(abs(delta))} al cliente y la venta queda como cortesía, sin cobro. Autoriza solo si se le va a entregar ese dinero` })
    if (BigInt(payment.amountAppliedMinor) > sale.netMinor) warnings.push({ code: 'CHARGES_KEPT', message: 'La propina y el domicilio se quedan en la venta original, con su medio de pago. Si ese medio también está mal, corrígelo primero' })

    const quote: CorrectionQuote = {
      kind: 'CONTENT', saleId: sale.saleId, saleReference: sale.reference, soldAt: sale.createdAt.toISOString(),
      originalSession: { id: original.id, registerName: await work.registerName(original.registerId), status: original.status }, drawerName: await work.registerName(current.registerId),
      changes: describeChanges(sale, draft, lines, await this.withoutStock(work, sale)),
      settlement: !isCash ? 'NON_CASH' : current.id === original.id ? 'ORIGINAL_OPEN' : 'CURRENT',
      before: { methodName: payment.methodNameSnapshot, paymentKind: payment.paymentKind, netMinor: sale.netMinor.toString(), taxMinor: sale.taxMinor.toString(), discountMinor: sale.discountMinor.toString(), settledMinor: refundCash.toString(), lines: linesView(sale.lines) },
      after: { methodName: method.name, paymentKind: method.kind, netMinor: next.netMinor.toString(), taxMinor: next.taxMinor.toString(), discountMinor: next.discountMinor.toString(), settledMinor: settled.toString(), lines: linesView(lines) },
      differenceMinor: (next.netMinor - sale.netMinor).toString(), cashDeltaMinor: (isCash ? delta : 0n).toString(), customerDeltaMinor: delta.toString(),
      inventory: [], profitDeltaMinor: null,
      fiscal: invoiced && !courtesy ? { code: 'FISCAL_NOTE', message: 'Saldrá una nota que anula el documento electrónico anterior y un documento nuevo con otro número' } : null,
      roundingOptions: cash.options, warnings, blockers
    }

    return { kind: 'CONTENT', quote, context, method, refundSale, lines, splits, netMinor: next.netMinor, settledMinor: settled, refundCashMinor: refundCash, rounding: cash.options ? draft.rounding : null, discount: draft.discount, externalReference: draft.externalReference }
  }

  /** Una venta con neto cero nunca expide documento: su intención fiscal queda bloqueada (ZERO_TOTAL) y no hay nada que anular. */
  private async invoiced (work: CorrectionWork, sale: SoldSale): Promise<boolean> {
    return sale.netMinor > 0n && await work.hasFiscalDocument(sale.reference)
  }

  /** Una venta corregida conserva el dinero de la original: se mira toda su cadena de versiones. */
  private async walletFacts (work: CorrectionWork, sale: SoldSale, payId: string, reference: string | null): Promise<Awaited<ReturnType<CorrectionWork['walletFacts']>>> {
    const saleIds = [...new Set([sale.saleId, ...(await work.versions(sale.saleId)).map(version => version.saleId)])]

    return await work.walletFacts({ payId, saleIds, reference })
  }

  /** La referencia va en su propia línea y con autor: nunca mezclada con lo que afirma el sistema. */
  private async describeProof (work: CorrectionWork, { sale, warnings }: Context, proof: string | null, expected: boolean): Promise<void> {
    if (proof === null) {
      if (expected) warnings.push({ code: 'PROOF_MISSING', message: 'No se indicó la referencia del pago' })

      return
    }
    warnings.push({ code: 'PROOF', message: `Referencia escrita por ${await work.personName(this.actor.id)}: «${proof}»` })
    if (await work.proofUses(proof, sale.saleId) > 0) warnings.push({ code: 'PROOF_REPEATED', message: 'Esa referencia ya respalda otra venta. Comprueba que el pago cubra las dos' })
  }

  /** Por qué, aunque se pida, un producto quitado no vuelve al inventario. */
  private async withoutStock (work: CorrectionWork, sale: SoldSale): Promise<Map<string, string>> {
    const reasons = new Map<string, string>()
    const ids = [...new Set(sale.lines.map(line => line.productId))]
    const extras = [...new Set(sale.lines.flatMap(line => line.extras.map(extra => extra.extraId)))]
    const managed = await work.stock([...ids.map(unitId => ({ unitType: 'PRODUCT' as const, unitId })), ...extras.map(unitId => ({ unitType: 'EXTRA' as const, unitId }))])

    for (const id of extras) if (!managed.has(`EXTRA:${id}`)) reasons.set(id, 'no lleva inventario')
    for (const id of ids) {
      if (await work.ingredients(id, 1)) reasons.set(id, 'ya se preparó, sus insumos no vuelven')
      else if (!managed.has(`PRODUCT:${id}`)) reasons.set(id, 'no lleva inventario')
    }

    return reasons
  }

  /** El cajón nunca queda en negativo. El saldo exacto solo se dice a quien puede verlo (conteo ciego). */
  private checkDrawer ({ blockers, warnings }: Context, session: CashSession, delta: bigint): void {
    const verdict = drawerCovers(BigInt(session.expectedBalanceMinor), delta, BigInt(policyOf(session).minimumFloatMinor))
    const reveal = this.options.revealBalance(session)

    if (!verdict.ok) {
      blockers.push({
        code: 'CORRECTION_DRAWER_SHORT',
        message: `La caja no alcanza para sacar ${formatPesos(abs(delta))}${reveal ? `: faltan ${formatPesos(verdict.shortfallMinor)}` : ''}. Ingresa efectivo con su soporte desde Caja o hazlo desde otra caja tuya con saldo`
      })
    } else if (verdict.belowMinimum && reveal) {
      warnings.push({ code: 'BELOW_MINIMUM_FLOAT', message: 'La caja quedará por debajo de su base mínima' })
    }
  }

  /**
   * Un plato descuenta sus insumos al venderse. Si su receta cambió después, volver a venderlo descontaría otra cosa y el
   * inventario se movería por algo que no cambió: se rechaza y se remite a la devolución.
   */
  private async checkRecipes (work: CorrectionWork, sale: SoldSale, blockers: Notice[]): Promise<void> {
    const rows = await work.costRows(sale.saleId)

    if (rows === null) return
    const units: Parameters<typeof recipeProblem>[1][number][] = []

    for (const line of sale.lines) {
      const recipe = await work.ingredients(line.productId, line.quantity)

      if (recipe) units.push(...recipe.map(ingredient => ({ unitId: ingredient.ingredientId, qty: ingredient.quantity, dish: line.productId, name: line.name })))
      else units.push({ unitId: line.productId, qty: line.quantity, dish: null, name: line.name })
    }
    const problem = recipeProblem(rows, units)

    if (problem) blockers.push({ code: 'CORRECTION_RECIPE_CHANGED', message: problem })
  }

  // ---------------------------------------------------------------- Ejecución

  private async execute (work: CorrectionWork, plan: Plan, by: Author): Promise<Outcome> {
    return plan.kind === 'PAYMENT' ? await this.executePayment(work, plan, by) : await this.executeContent(work, plan, by)
  }

  private async executePayment (work: CorrectionWork, plan: PaymentPlan, by: Author): Promise<Outcome> {
    const { sale, payment, original } = plan.context
    const { method, settledMinor: settled, cashDeltaMinor: cashDelta } = plan
    const closed = original.status === 'CLOSED'
    const at = this.now().toISOString()
    const mode = cashDelta === 0n ? 'NON_CASH' : closed ? 'COUNT_VARIANCE' : 'CASH_MOVED'
    const cash = method.kind === 'CASH'
    // El cobro nuevo ocupa el lugar del anterior: mismo turno, misma fecha y misma persona. Solo cambia el medio.
    const next: SalePayment = {
      ...payment, id: randomUUID(), payId: method.payId, paymentKind: method.kind, methodNameSnapshot: method.name, settlementAmountMinor: settled.toString(),
      roundingDeltaMinor: (settled - BigInt(payment.amountAppliedMinor)).toString(), cashTenderedMinor: cash ? settled.toString() : null, cashChangeMinor: cash ? '0' : null,
      externalReference: plan.externalReference, idempotencyKey: `correction:${by.id}`, requestHash: fingerprint({ correction: by.id, methodId: method.payId }), createdAt: at, policySnapshot: withCorrection(original.policySnapshot, { id: by.id, mode })
    }

    await work.replacePayment({ ...payment, policySnapshot: withCorrection(payment.policySnapshot, { id: by.id, mode }) }, next)
    if (mode === 'CASH_MOVED') {
      const reason = `Corrección del medio de pago: ${by.reason}`.slice(0, 1000)

      if (payment.paymentKind === 'CASH') {
        const movement = await work.saleMovement(payment.id)

        ensure(movement, 'CORRECTION_CASH_EVIDENCE', 'El cobro en efectivo de esta venta no tiene su movimiento de caja. Requiere conciliación')
        await work.moveCash(original, this.actor, { type: 'REVERSAL', direction: 'OUT', amountMinor: BigInt(payment.settlementAmountMinor), originalMovementId: movement.id, reason, reference: sale.reference, key: `correction-out:${by.id}` })
      } else await work.moveCash(original, this.actor, { type: 'SALE_CASH', direction: 'IN', amountMinor: settled, paymentId: next.id, reason, reference: sale.reference, key: `correction-in:${by.id}` })
    }
    const facts = (p: SalePayment) => ({ paymentId: p.id, paymentKind: p.paymentKind, amountAppliedMinor: String(p.amountAppliedMinor), settlementAmountMinor: String(p.settlementAmountMinor) })

    await work.post(paymentCorrectionEntry({
      correctionId: by.id, saleId: sale.saleId, saleReference: sale.reference, sessionId: original.id, registerId: original.registerId, actorId: this.actor.id, at, previous: facts(payment), next: facts(next),
      closed: closed && cashDelta !== 0n ? { varianceMinor: BigInt(original.varianceMinor ?? '0'), closedAt: String(original.closedAt) } : null
    }))
    await work.setSaleMethod(sale.saleId, method.payId)

    return { newPaymentId: next.id, cashDeltaMinor: (closed ? 0n : cashDelta).toString(), countExplainedMinor: (closed ? cashDelta : 0n).toString(), profitDeltaMinor: '0', inventory: [] }
  }

  private async executeContent (work: CorrectionWork, plan: ContentPlan, by: Author): Promise<Outcome> {
    const { refundSale, splits, lines, context } = plan
    const { sale, payment, current } = context
    const at = this.now().toISOString()
    const recipes = new Map<string, Awaited<ReturnType<CorrectionWork['ingredients']>>>()

    for (const { productId } of [...splits, ...lines]) if (!recipes.has(productId)) recipes.set(productId, await work.ingredients(productId, 1))
    const ingredients = [...recipes.values()].flatMap(recipe => (recipe ?? []).map(ingredient => ingredient.ingredientId))
    const extraIds = [...new Set([...sale.lines, ...lines].flatMap(line => line.extras.map(extra => extra.extraId)))]
    const units: UnitRef[] = [
      ...[...new Set([...recipes.keys(), ...ingredients])].map(unitId => ({ unitType: 'PRODUCT' as const, unitId })), ...extraIds.map(unitId => ({ unitType: 'EXTRA' as const, unitId }))
    ]
    const [costBefore, stockBefore] = [netCost(await work.costRows(sale.saleId) ?? []), await work.stock(units)]
    // 1. Vuelve toda la venta original. Lo que sigue en la versión nueva regresa al inventario y sale otra vez al mismo costo.
    const reference = nextReference(sale.reference)
    const refundPlan = planRefund({ scope: 'FULL_REMAINING', defaultDisposition: 'NO_STOCK' } as never, refundSale, [])
    const refund: SaleRefund = {
      id: randomUUID(), idStore: this.actor.storeId, saleId: sale.saleId, originalPaymentId: payment.id, saleReference: sale.reference, cashSessionId: payment.paymentKind === 'CASH' ? current.id : null,
      scope: 'FULL_REMAINING', status: 'COMPLETED', amountMinor: refundPlan.total.toString(), reason: `Corrección → ${reference}: ${by.reason}`.slice(0, 1000), requestedBy: this.actor.id, requestedAt: at,
      idempotencyKey: `correction:${by.id}`, requestHash: fingerprint({ correction: by.id }), confirmedBy: null, confirmedAt: null, paymentId: null, externalReference: null, cancelReason: null, cancelledBy: null, cancelledAt: null,
      ...(taxVersioned(refundSale) ? { taxEngineVersion: refundSale.taxEngineVersion } : {})
    }
    const items = await this.refundItems(work, refund, refundSale, refundPlan.lines, splits)

    await work.refunds.insertRefund(refund, items)
    const soldLines = new Map(refundSale.lines.map(line => [line.lineId, line]))
    const restocked = items.filter(item => item.disposition === 'RESTOCK').map(item => ({ item, sold: soldLines.get(item.shoppingCartId)! }))

    await assertRestockable(work.refunds, restocked.map(({ item, sold }) => ({ sold, quantity: item.quantity, previous: 0 })))
    for (const { item, sold } of restocked) await work.refunds.restoreStock(refund, sold, item, 0)
    // Lo que sigue en la versión nueva y la devolución no reintegró vuelve aquí, para salir otra vez con ella.
    for (const [index, split] of splits.entries()) {
      const back = async (kind: 'PRODUCT' | 'EXTRA', catalogId: string, quantity: number): Promise<void> => { await work.refunds.restoreForCorrection(refund, { kind, catalogId, quantity, reference: `${by.id}:${index}` }) }
      const recipe = recipes.get(split.productId)

      for (const ingredient of split.kept > 0 ? recipe ?? [] : []) await back('PRODUCT', ingredient.ingredientId, ingredient.quantity * split.kept)
      if (restocked.some(({ item }) => item.shoppingCartId === split.lineId)) continue
      if (split.kept > 0 && !recipe) await back('PRODUCT', split.productId, split.kept)
      for (const extra of split.extras) await back('EXTRA', extra.extraId, extra.quantity)
    }

    const keptCount = splits.filter(split => split.kept > 0).length
    // 2. La versión nueva entra a la caja ANTES de que salga lo anterior: el cajón solo tiene que cubrir la diferencia.
    const created = await work.registerVersion({
      reference, clientId: sale.clientId, method: plan.method, sessionId: current.id, actor: this.actor, idempotencyKey: `correction-sale:${by.id}`, netMinor: plan.netMinor, settledMinor: plan.settledMinor, rounding: plan.rounding,
      // Lo agregado se registra como cualquier venta nueva: precio, impuesto y reglas del catálogo de hoy.
      discount: plan.discount, lines: lines.map((line, index) => index < keptCount ? line : { ...line, terms: null }), returned: returnedCosts(await work.costRows(sale.saleId) ?? []),
      originalSaleId: sale.saleId, externalReference: plan.quote.customerDeltaMinor.startsWith('-') ? null : plan.externalReference
    })
    const registered = await work.sale(reference)

    ensure(registered?.netMinor === plan.netMinor && registered.taxMinor === BigInt(plan.quote.after.taxMinor), 'CORRECTION_CHANGED', 'El total o el impuesto cambiaron mientras se corregía la venta. Vuelve a intentarlo')
    // El comprobante es de la diferencia que se le devolvió al cliente; si pagó más, lo lleva el cobro de la versión nueva.
    const proof = plan.quote.customerDeltaMinor.startsWith('-') && payment.paymentKind !== 'CASH' ? plan.externalReference : null
    const paymentId = payment.paymentKind === 'CASH'
      ? await work.refunds.settleCash(refund, refundSale.payment, this.actor.id, () => plan.refundCashMinor)
      : await work.refunds.settleExternal(refund, refundSale.payment, this.actor.id, proof)

    await work.refunds.markCompleted(refund.id, { paymentId, confirmedBy: this.actor.id, confirmedAt: at, externalReference: proof, confirmationKey: null, confirmationHash: null })
    work.refunds.markCatalogChanged()

    const oldCost = netCost(await work.costRows(sale.saleId) ?? [])
    const newCost = netCost(await work.costRows(created.saleId) ?? [])
    const names = new Map<string, string>()

    for (const line of [...lines, ...sale.lines]) { names.set(`PRODUCT:${line.productId}`, line.name); for (const extra of line.extras) names.set(`EXTRA:${extra.extraId}`, extra.name) }
    for (const recipe of recipes.values()) for (const ingredient of recipe ?? []) names.set(`PRODUCT:${ingredient.ingredientId}`, ingredient.name)
    const inventory = [...await work.stock(units)].map(([key, stock]) => ({ unit: key, name: names.get(key) ?? 'Producto', delta: stock - (stockBefore.get(key) ?? stock) })).filter(row => row.delta !== 0).sort((a, b) => a.name.localeCompare(b.name))
    const { before, after } = plan.quote
    const income = BigInt(after.netMinor) - BigInt(after.taxMinor) - (BigInt(before.netMinor) - BigInt(before.taxMinor))

    return {
      refundId: refund.id, resultSaleId: created.saleId, resultReference: reference, cashDeltaMinor: plan.quote.cashDeltaMinor, countExplainedMinor: '0', inventory,
      profitDeltaMinor: costBefore === null || oldCost === null || newCost === null ? null : (income - (oldCost + newCost - costBefore)).toString()
    }
  }

  /**
   * Un ítem por línea, con la línea completa. Si algo de ella no vuelve al inventario pero la línea sigue, la devolución no
   * reintegra nada (`NO_STOCK`) y lo que sigue se reintegra aparte: el destino de lo quitado queda en los cambios firmados.
   */
  private async refundItems (work: CorrectionWork, refund: SaleRefund, sale: RefundSaleSnapshot, planned: ReturnType<typeof planRefund>['lines'], splits: readonly LineSplit[]): Promise<SaleRefundItem[]> {
    const byLine = new Map(splits.map(split => [split.lineId, split]))
    const soldLines = new Map(sale.lines.map(line => [line.lineId, line]))
    const blocks = await work.refunds.restockBlocks(sale.lines.flatMap(line => [{ kind: 'PRODUCT' as const, id: line.catalogProductId }, ...line.extras.map(extra => ({ kind: 'EXTRA' as const, id: extra.catalogExtraId }))]))

    return planned.map(line => {
      const split = byLine.get(line.lineId)!
      const sold = soldLines.get(line.lineId)!
      const block = blockOf({ sold }, blocks)

      ensure(!block || block.reason === 'UNMANAGED', 'CORRECTION_PRODUCT_DELETED', `«${sold.productName}» o uno de sus complementos ya no está en el catálogo. Usa una devolución`)
      const wanted = !split.reduced ? 'RESTOCK' : split.kept > 0 && split.removed !== 'RESTOCK' ? 'NO_STOCK' : split.removed

      return {
        id: randomUUID(), idStore: this.actor.storeId, refundId: refund.id, shoppingCartId: line.lineId, quantity: split.sold, amountMinor: line.amountMinor.toString(), disposition: block && wanted === 'RESTOCK' ? 'NO_STOCK' : wanted,
        ...(taxVersioned(sale) ? { taxCode: line.tax?.taxCode ?? null, taxRate: line.tax?.rate ?? null, taxBaseMinor: line.tax ? line.tax.baseMinor.toString() : null, taxAmountMinor: line.tax ? line.tax.taxMinor.toString() : null } : {})
      }
    })
  }
}
