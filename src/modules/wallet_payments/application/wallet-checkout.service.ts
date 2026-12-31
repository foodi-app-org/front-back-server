import { randomBytes, randomUUID } from 'node:crypto'

import { type QrProblem, readQr } from '../domain/emv-qr'
import type {
 AdvanceBook, ManualAccount, ProviderAccess, ReverseResult, SaleSettler, StockHold, WalletAccount, WalletAttempt, WalletCheckout, WalletCredentials, WalletGateway, WalletOperator, WalletReceipt, WalletSettings
} from '../domain/ports'
import { accountKey, walletPortion } from '../domain/sale-command'
import {
  CHECKOUT_INCIDENTS, CREDITABLE_STATUSES, evidenceProblem, LIVE_STATUSES, nextPollDelay, normalizeReference, outstanding, PAID_INCIDENTS, POLL_MS, POLLED_STATUSES, PROVIDER, type ProviderStatus, REFERENCE_FORMAT, REQUEST_STALE_MS, requireWallet,
  REVERSAL_STALE_MS, safeError, SECONDARY_INCIDENTS, SLOW_AFTER_MS, spellings, UNCONFIRMED_FAILURES, UNCONFIRMED_MS, type WalletEnvironment, WalletError, type WalletMode, watchDelay
} from '../domain/wallet-payment'
import { isDuplicate, type WalletRepository } from '../infrastructure/wallet.repository'

type Tx = Parameters<WalletRepository['insertAttempt']>[1]

export interface CheckoutView { checkout: WalletCheckout, attempts: WalletAttempt[], receipts: WalletReceipt[], outstandingMinor: bigint }
/** Sin `payId`, el medio «Nequi» se crea con la cuenta: ningún comercio nace con una billetera digital. */
export interface AccountInput extends WalletCredentials { payId?: string | null, merchantCode: string }
export interface ManualAccountInput {
  payId?: string | null, qrValue: string, holderName: string, businessName?: string | null, phone?: string | null, businessKey?: string | null
  /** El propietario comprobó en Nequi a quién le paga el código. */
  beneficiaryVerified: boolean
}
export interface ManualConfirmation { /** Lo genera la caja: repetir el toque no acredita dos veces. */ confirmationId: string, receivedMinor: bigint, reference?: string | null, sessionId: string }
export interface WalletDeps {
  stock: StockHold<Tx>, advances: AdvanceBook<Tx>
  repository: WalletRepository, gateway: WalletGateway, settler: SaleSettler
  vault: { seal(name: string, value: string): string, open(name: string, sealed: string): string }
  /** Ambiente habilitado en este equipo; null = módulo apagado. */
  environment: () => WalletEnvironment | null
  /** Medio activo y clasificado como billetera digital. */
  methodIsWallet: (payId: string) => Promise<boolean>
  /** Bloquea la mesa o el pedido que cobra la venta; false si cambió desde que se leyó. */
  accountUnchanged: (command: string, transaction: Tx) => Promise<boolean>
  ownsOpenSession: (sessionId: string, actorId: string, transaction: Tx) => Promise<boolean>
  fingerprint: (value: unknown) => string
  wake?: (atMs: number) => void
  now?: () => number
}

const SYSTEM = 'system'
const MAX_COMMAND_BYTES = 256 * 1024
const SETTLE_RETRIES = 6
const ZERO = BigInt(0)
const METHOD_INVALID = 'El medio de pago de la cuenta ya no es una billetera digital activa. Corrígelo en Cajas o elige otro en la cuenta.'
/** Código corto de una falla local, para `lastCode`: nunca el mensaje. */
const codeOf = (error: unknown): string => (error instanceof WalletError ? error.code : error instanceof Error ? error.name : 'INTERNAL').slice(0, 40)
/** Las claves no sirven: la operación no llegó a ejecutarse. */
const UNAUTHORIZED = /^(TOKEN_)?HTTP_4(00|01|03)$/
/** En REVIEW solo se consulta lo que quedó en duda tras un reverso rechazado. */
const isPolled = (attempt: WalletAttempt): boolean => POLLED_STATUSES.includes(attempt.status) && (attempt.status !== 'REVIEW' || attempt.nextCheckAtMs !== null)
const pollDelay = (attempt: WalletAttempt, ageMs: number): number => (['RELEASED', 'REVIEW'].includes(attempt.status) ? watchDelay : nextPollDelay)(ageMs, attempt.failures)
const QR_PROBLEMS: Record<QrProblem, string> = {
  EMPTY: 'La imagen no contiene un código QR',
  TOO_LONG: 'Ese código es demasiado largo para ser un QR de cobro',
  DAMAGED: 'El código se leyó incompleto o está alterado. Descárgalo otra vez desde Nequi y vuelve a cargarlo.',
  FIXED_AMOUNT: 'Ese código es de un solo cobro o tiene un valor fijo. Carga el QR de tu negocio, el que sirve para cualquier valor.',
  FOREIGN: 'Ese código no es de un comercio en Colombia que reciba pesos'
}

/** Otra transacción cambió la fila después de leerla: se deshace todo y la próxima consulta decide. */
class Superseded extends Error {}
const stillMine = (moved: boolean): void => { if (!moved) throw new Superseded() }
const ACCOUNT_OPEN = 'Esta cuenta ya tiene un cobro con QR abierto. Termínalo o elige «Cobrar de otra forma» antes de cobrarla otra vez.'

export class WalletCheckoutService {
  private readonly now: () => number

  constructor (private readonly deps: WalletDeps) { this.now = deps.now ?? Date.now }

  private get repo (): WalletRepository { return this.deps.repository }

  private environment (): WalletEnvironment {
    const environment = this.deps.environment()

    requireWallet(environment, 'WALLET_DISABLED', 'El cobro con QR verificado no está habilitado en este equipo')

    return environment
  }

  private access (account: WalletAccount): ProviderAccess {
    return { accountId: account.id, environment: account.environment, merchantCode: account.merchantCode, credentials: JSON.parse(this.deps.vault.open(`wallet:${account.provider}:${account.environment}`, account.sealed)) as WalletCredentials }
  }

  /**
   * Cuentas con las que se puede seguir un intento: la suya y, si sus claves ya no sirven, la activa del MISMO comercio y
   * ambiente. Rotar claves no deja ciego un QR abierto; una cuenta de otro receptor nunca lo consulta.
   */
  private async accesses (attempt: WalletAttempt): Promise<ProviderAccess[]> {
    const [own, active] = [await this.repo.account(attempt.accountId), await this.repo.activeAccount()]

    requireWallet(own, 'WALLET_NOT_CONFIGURED', 'La cuenta del intento no existe')
    const same = active && active.id !== own.id && active.provider === own.provider && active.environment === own.environment && active.merchantCode === own.merchantCode
    const usable: ProviderAccess[] = []
    let failure: unknown

    for (const account of same ? [own, active] : [own]) {
      try { usable.push(this.access(account)) } catch (error) { failure = error }
    }
    if (!usable.length) throw failure

    return usable
  }

  private async askStatus (attempt: WalletAttempt, qrValue: string): Promise<ProviderStatus> {
    let status: ProviderStatus = { kind: 'UNAVAILABLE', code: 'NO_ACCESS' }

    try {
      for (const access of await this.accesses(attempt)) {
        status = await this.deps.gateway.status(access, qrValue)
        if (status.kind !== 'UNAVAILABLE' || !UNAUTHORIZED.test(status.code)) return status
      }
    } catch (error) { return { kind: 'UNAVAILABLE', code: codeOf(error) } }

    return status
  }

  /** Prueba la conexión antes de guardar: unas claves que no autentican no reemplazan a las vigentes. */
  async saveAccount (actorId: string, input: AccountInput): Promise<void> {
    const environment = this.environment()
    const { payId, merchantCode } = input
    const credentials: WalletCredentials = { clientId: input.clientId.trim(), clientSecret: input.clientSecret.trim(), apiKey: input.apiKey.trim() }

    requireWallet(/^[A-Z]{2,4}_\d{1,20}$/.test(merchantCode), 'WALLET_MERCHANT_INVALID', 'Escribe la identificación del comercio como la registró Nequi, por ejemplo NIT_900123456')
    requireWallet(Object.values(credentials).every(value => value && value.length <= 300 && /^[\x21-\x7e]+$/.test(value)), 'WALLET_CREDENTIALS_INVALID', 'Completa las tres credenciales del comercio')
    requireWallet(!payId || await this.deps.methodIsWallet(payId), 'WALLET_METHOD_INVALID', 'Elige un medio de pago activo clasificado como billetera digital')
    const sealed = this.deps.vault.seal(`wallet:${PROVIDER}:${environment}`, JSON.stringify(credentials))
    const probe = await this.deps.gateway.probe({ accountId: `probe-${randomUUID()}`, environment, merchantCode, credentials })

    requireWallet(probe.ok, 'WALLET_PROBE_FAILED', `Nequi no aceptó la conexión (${probe.code}). No se guardó ningún cambio.`)
    const at = this.now()
    // Renovar claves sin elegir medio conserva el que ya usan los cobros abiertos.
    const current = payId ? null : await this.repo.activeAccount()
    const kept = payId || (current && await this.deps.methodIsWallet(current.payId) ? current.payId : null)

    await this.repo.transaction(async transaction => {
      await this.repo.replaceAccount({ provider: PROVIDER, environment, payId: kept ?? await this.repo.ownMethod(transaction), merchantCode, clientHint: `…${credentials.clientId.slice(-4)}`, sealed, verifiedAtMs: at, createdBy: actorId, createdAtMs: at }, at, transaction)
      await this.repo.log({ kind: 'ACCOUNT_SAVED', detail: `${environment} ${merchantCode}`, actorId, atMs: at }, transaction)
    })
  }

  async testAccount (): Promise<{ ok: boolean, code: string }> {
    const account = await this.repo.activeAccount()

    requireWallet(account, 'WALLET_NOT_CONFIGURED', 'El comercio no ha configurado su cuenta')

    return await this.deps.gateway.probe(this.access(account))
  }

  async retireAccount (actorId: string): Promise<void> {
    const at = this.now()

    await this.repo.transaction(async transaction => {
      await this.repo.replaceAccount(null, at, transaction)
      await this.repo.log({ kind: 'ACCOUNT_RETIRED', actorId, atMs: at }, transaction)
    })
  }

  /** QR fijo del comercio. Cambiar cualquier dato crea una versión nueva y exige volver a comprobar a quién le paga. */
  async saveManualAccount (actorId: string, input: ManualAccountInput): Promise<void> {
    const qrValue = input.qrValue.trim()
    const reading = readQr(qrValue)
    const clean = (value: string | null | undefined): string | null => value?.trim() || null
    const phone = clean(input.phone?.replace(/[\s-]/g, ''))
    const [holderName, businessName, businessKey] = [input.holderName.trim(), clean(input.businessName), clean(input.businessKey)]

    requireWallet(!reading.problem, 'WALLET_QR_INVALID', QR_PROBLEMS[reading.problem ?? 'EMPTY'])
    requireWallet(/^[\x20-\x7e\u00a0-\u024f]+$/.test(qrValue), 'WALLET_QR_INVALID', 'El código tiene caracteres que un QR de cobro no usa')
    requireWallet(holderName.length >= 3 && [holderName, businessName, businessKey].every(value => !value || value.length <= 100), 'WALLET_HOLDER_REQUIRED', 'Escribe el nombre del titular como aparece en Nequi (máximo 100 caracteres)')
    requireWallet(!phone || /^3\d{9}$/.test(phone), 'WALLET_PHONE_INVALID', 'El número Nequi tiene 10 dígitos y empieza por 3')
    requireWallet(input.beneficiaryVerified, 'WALLET_BENEFICIARY_UNVERIFIED', 'Escanea el código con Nequi y confirma que el nombre que aparece es el de tu negocio antes de activarlo')
    requireWallet(!input.payId || await this.deps.methodIsWallet(input.payId), 'WALLET_METHOD_INVALID', 'Elige un medio de pago activo clasificado como billetera digital')
    const at = this.now()
    const current = input.payId ? null : (await this.repo.manualAccount())?.payId ?? (await this.repo.activeAccount())?.payId
    const kept = input.payId || (current && await this.deps.methodIsWallet(current) ? current : null)

    await this.repo.transaction(async transaction => {
      await this.repo.replaceManualAccount({
        provider: PROVIDER, status: 'ACTIVE', payId: kept ?? await this.repo.ownMethod(transaction), qrValue, qrName: reading.merchantName?.slice(0, 100) ?? null, holderName, businessName, phone, businessKey,
        verifiedBy: actorId, verifiedAtMs: at, createdBy: actorId, createdAtMs: at
      }, at, transaction)
      await this.repo.log({ kind: 'MANUAL_QR_SAVED', detail: `Titular: ${holderName}`, actorId, atMs: at }, transaction)
    })
  }

  /** Pausar conserva el QR y deja de ofrecerlo; el medio vuelve a cobrarse como cualquier otro. */
  async setManualActive (actorId: string, active: boolean): Promise<void> {
    await this.repo.transaction(async transaction => {
      const account = await this.repo.manualAccount(transaction)

      requireWallet(account, 'WALLET_NOT_CONFIGURED', 'Primero carga el QR del comercio')
      if (await this.repo.setManualStatus(account.id, active ? 'ACTIVE' : 'PAUSED', transaction)) await this.repo.log({ kind: active ? 'MANUAL_QR_ENABLED' : 'MANUAL_QR_PAUSED', actorId, atMs: this.now() }, transaction)
    })
  }

  async retireManualAccount (actorId: string): Promise<void> {
    const at = this.now()

    await this.repo.transaction(async transaction => {
      await this.repo.replaceManualAccount(null, at, transaction)
      await this.repo.log({ kind: 'MANUAL_QR_RETIRED', actorId, atMs: at }, transaction)
    })
  }

  async saveSettings (actorId: string, changes: Partial<WalletSettings>): Promise<void> {
    const at = this.now()

    await this.repo.transaction(async transaction => {
      const next = { ...await this.repo.settings(transaction), ...Object.fromEntries(Object.entries(changes).filter(([, value]) => value != null)) } as WalletSettings

      requireWallet(Number.isInteger(next.holdMinutes) && next.holdMinutes >= 10 && next.holdMinutes <= 1440, 'WALLET_SETTINGS_INVALID', 'El inventario se puede apartar entre 10 minutos y 24 horas')
      requireWallet(['COLLECT', 'APPROVE'].includes(next.confirmBy), 'WALLET_SETTINGS_INVALID', 'Elige quién puede confirmar los pagos')
      await this.repo.saveSettings(next, actorId, at, transaction)
      await this.repo.log({ kind: 'SETTINGS_SAVED', detail: JSON.stringify(next).slice(0, 300), actorId, atMs: at }, transaction)
    })
  }

  async view (id: string): Promise<CheckoutView | null> {
    const checkout = await this.repo.checkout(id)

    return checkout ? (await this.views([checkout]))[0] : null
  }

  async pending (limit = 50, userId: string | null = null): Promise<CheckoutView[]> { return await this.views(await this.repo.openCheckouts(limit, userId)) }

  private async views (checkouts: WalletCheckout[]): Promise<CheckoutView[]> {
    const ids = checkouts.map(checkout => checkout.id)
    const [attempts, receipts] = await Promise.all([this.repo.attempts(ids), this.repo.receipts(ids)])

    return checkouts.map(checkout => {
      const own = receipts.filter(receipt => receipt.checkoutId === checkout.id)

      return { checkout, attempts: attempts.filter(attempt => attempt.checkoutId === checkout.id), receipts: own, outstandingMinor: outstanding(checkout.walletTotalMinor, own) }
    })
  }

  private async must (id: string): Promise<CheckoutView> {
    const view = await this.view(id)

    requireWallet(view, 'WALLET_CHECKOUT_NOT_FOUND', 'El cobro no existe')

    return view
  }

  /**
   * Abre el cobro de una venta o recupera el vigente. El servidor ensaya el registro completo (precios, existencias, caja,
   * permisos) antes de pedir dinero: si la venta no se puede registrar, no hay QR.
   */
  async start (command: unknown, operator: WalletOperator, requestedMinor?: bigint | null, mode: WalletMode = 'VERIFIED'): Promise<CheckoutView> {
    const account = mode === 'MANUAL' ? await this.manualReady() : await this.verifiedReady()
    const proceed = async (id: string): Promise<CheckoutView> => 'merchantCode' in account ? await this.requestQr(id, account, requestedMinor) : await this.must(id)
    const portion = walletPortion(command, account.payId)
    const body = JSON.stringify(command)

    requireWallet(Buffer.byteLength(body) <= MAX_COMMAND_BYTES, 'WALLET_SALE_INVALID', 'La venta es demasiado grande')
    const commandHash = this.deps.fingerprint({ command: JSON.parse(body), operator: operator.id })
    const known = await this.repo.latestCheckout(portion.saleReference)
    const replaced: Array<{ checkout: WalletCheckout, refuse: (ok: boolean) => void }> = []
    const replace = async (checkout: WalletCheckout, refuse: (ok: boolean) => void): Promise<void> => {
      refuse(checkout.status === 'OPEN' && await this.isUnused(checkout.id))
      replaced.push({ checkout, refuse })
    }

    if (known && known.status !== 'CANCELLED') {
      if (known.commandHash === commandHash && known.mode === mode) return known.status === 'OPEN' ? await proceed(known.id) : await this.must(known.id)
      await replace(known, ok => { requireWallet(ok, 'WALLET_CHECKOUT_CHANGED', 'La venta cambió y tiene un cobro electrónico anterior sin resolver. Resuélvelo antes de cobrar otra vez.') })
    }
    const charged = accountKey(command)
    const other = await this.repo.openForAccount(charged)

    if (other && other.id !== known?.id) await replace(other, ok => { requireWallet(ok, 'WALLET_CHECKOUT_OPEN', ACCOUNT_OPEN) })
    requireWallet(mode === 'VERIFIED' || !await this.repo.saleAwaitsProvider(portion.saleReference, charged), 'WALLET_PROVIDER_PENDING', 'Esta venta tuvo un QR automático que el cliente todavía puede pagar. No se puede confirmar a mano: usa otro medio de pago.')
    requireWallet(await this.deps.methodIsWallet(account.payId), 'WALLET_METHOD_INVALID', METHOD_INVALID)
    const rehearsal = await this.deps.settler.rehearse(body, operator, account.payId, replaced.map(({ checkout }) => checkout.id))

    requireWallet(rehearsal.ok, rehearsal.code ?? 'WALLET_SALE_REJECTED', rehearsal.message)
    const at = this.now()
    const checkout: WalletCheckout = {
      id: randomUUID(), saleReference: portion.saleReference, accountKey: charged, mode, payId: account.payId, status: 'OPEN', commandHash, command: body, operator: JSON.stringify(operator), openedBy: operator.id, operatorId: operator.id, sessionId: portion.sessionId,
      saleTotalMinor: portion.saleMinor, walletTotalMinor: portion.walletMinor, saleId: null, problem: null, settleFailures: 0, nextSettleAtMs: null, createdAtMs: at, updatedAtMs: at
    }

    try {
      await this.repo.transaction(async transaction => {
        requireWallet(await this.deps.accountUnchanged(body, transaction), 'WALLET_SALE_REJECTED', 'La cuenta cambió en otro equipo. Actualízala antes de cobrar.')
        // El cobro anterior se cierra solo si el nuevo queda abierto: un ensayo rechazado no se lo quita a quien lo tiene en pantalla.
        for (const { checkout: previous, refuse } of replaced) refuse(await this.discardUnused(previous.id, operator.id, transaction))
        await this.repo.insertCheckout(checkout, transaction)
        await this.deps.stock.reserve(checkout, transaction)
        await this.repo.log({ kind: 'CHECKOUT_OPENED', checkoutId: checkout.id, actorId: operator.id, atMs: at }, transaction)
      })
    } catch (error) {
      // Doble toque: ganó la otra petición y se continúa con su cobro.
      const winner = isDuplicate(error) ? await this.repo.latestCheckout(portion.saleReference) : null

      if (winner?.commandHash !== commandHash || winner.mode !== mode) {
        requireWallet(!isDuplicate(error), 'WALLET_CHECKOUT_OPEN', ACCOUNT_OPEN)
        throw error
      }

      return await proceed(winner.id)
    }

    return await proceed(checkout.id)
  }

  private async verifiedReady (): Promise<WalletAccount> {
    const environment = this.environment()
    const account = await this.repo.activeAccount()

    requireWallet(account, 'WALLET_NOT_CONFIGURED', 'El comercio no ha configurado su cuenta')
    requireWallet(account.environment === environment, 'WALLET_ENVIRONMENT_MISMATCH', 'La cuenta configurada es de otro ambiente. No se generó ningún cobro.')

    return account
  }

  private async manualReady (): Promise<ManualAccount> {
    const account = await this.repo.manualAccount()

    requireWallet(account?.status === 'ACTIVE', 'WALLET_NOT_CONFIGURED', 'El comercio no tiene un QR de Nequi activo')

    return account
  }

  /**
   * Una persona comprobó el ingreso en la cuenta del comercio. Queda su nombre, la caja y la referencia del movimiento; nunca se
   * presenta como confirmado por el proveedor. Solo sirve en cobros con el QR fijo: uno automático incierto no se cierra así.
   */
  async confirmManual (checkoutId: string, actor: { id: string, canApprove: boolean }, input: ManualConfirmation): Promise<CheckoutView> {
    requireWallet(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.confirmationId), 'WALLET_CONFIRMATION_INVALID', 'Vuelve a abrir el cobro e intenta de nuevo')
    requireWallet(input.receivedMinor > ZERO, 'WALLET_AMOUNT_INVALID', 'Escribe el valor que llegó a Nequi')
    const reference = normalizeReference(input.reference ?? '')
    // Una acreditada por otra vía se guardó como se escribió.
    const written = [...new Set([reference, (input.reference ?? '').trim()])].filter(Boolean)
    let short: string | null = null
    const ready = await this.repo.transaction(async transaction => {
      const now = this.now()
      const checkout = await this.repo.lockCheckout(checkoutId, transaction)

      requireWallet(checkout, 'WALLET_CHECKOUT_NOT_FOUND', 'El cobro no existe')
      requireWallet(checkout.mode === 'MANUAL', 'WALLET_NOT_MANUAL', 'Este cobro lo confirma Nequi: no se puede dar por pagado a mano')
      const repeated = await this.repo.attempt(input.confirmationId, transaction)

      if (repeated) {
        requireWallet(repeated.checkoutId === checkoutId, 'WALLET_CONFIRMATION_INVALID', 'Vuelve a abrir el cobro e intenta de nuevo')
        const receipts = await this.repo.receipts([checkoutId], transaction)
        // El recibo guarda como mucho lo que faltaba: solo el que cerró el saldo pudo haber llegado por más.
        const amount = input.receivedMinor === repeated.amountMinor || (input.receivedMinor > repeated.amountMinor && outstanding(checkout.walletTotalMinor, receipts) === ZERO)
        const written = receipts.find(receipt => receipt.attemptId === repeated.id)?.externalId

        // Mismo identificador con otro ingreso: responder «listo» lo dejaría sin acreditar.
        requireWallet(amount && (written === undefined || written === (reference || `SIN-REFERENCIA:${input.confirmationId}`)), 'WALLET_CONFIRMATION_INVALID', 'Ese abono ya quedó registrado. Revisa el saldo y confirma el nuevo ingreso.')

        return checkout.nextSettleAtMs !== null
      }
      requireWallet(checkout.status === 'OPEN', 'WALLET_NOT_READY', 'Este cobro ya terminó')
      const settings = await this.repo.settings(transaction)
      const left = outstanding(checkout.walletTotalMinor, await this.repo.receipts([checkoutId], transaction))

      requireWallet(left > ZERO, 'WALLET_NOT_READY', 'Este cobro ya está pagado')
      requireWallet(await this.deps.ownsOpenSession(input.sessionId, actor.id, transaction), 'WALLET_SESSION_REQUIRED', 'Abre tu caja para confirmar el pago')
      requireWallet(settings.confirmBy === 'COLLECT' || actor.canApprove, 'WALLET_CONFIRM_FORBIDDEN', 'En este comercio solo confirma los pagos quien aprueba finanzas. Pídele que lo confirme.')
      requireWallet(reference || !settings.requireReference, 'WALLET_REFERENCE_REQUIRED', 'Escribe la referencia del movimiento que aparece en Nequi')
      requireWallet(!reference || REFERENCE_FORMAT.test(reference), 'WALLET_REFERENCE_INVALID', 'La referencia tiene entre 4 y 40 letras o números, como aparece en Nequi')
      requireWallet(!reference || (!await this.repo.referencesUsed(written, transaction) && !await this.repo.paymentReferenceUsed(checkout.payId, written, transaction)), 'WALLET_REFERENCE_USED', REFERENCE_USED)
      const about = { checkoutId, attemptId: input.confirmationId, actorId: actor.id, atMs: now }

      if (input.receivedMinor < left && !settings.allowPartial) {
        // El dinero existe aunque no se acepte: queda como incidencia, una por confirmación, hasta que alguien lo devuelva.
        short = `Llegaron ${pesos(input.receivedMinor)} de ${pesos(left)}`
        await this.repo.raise({ ...about, kind: 'PARTIAL_REJECTED', detail: `${short} y el comercio no recibe abonos: hay que devolverle ese dinero al cliente. Referencia ${reference || 'sin escribir'}` }, transaction)

        return false
      }
      const amountMinor = input.receivedMinor > left ? left : input.receivedMinor
      const account = await this.repo.manualAccount(transaction)
      const receipt = {
        id: randomUUID(), checkoutId, attemptId: input.confirmationId, externalId: reference || `SIN-REFERENCIA:${input.confirmationId}`, amountMinor, status: 'HELD' as const, saleId: null, salePaymentId: null,
        confirmedAtMs: now, confirmedBy: actor.id, sessionId: input.sessionId, environment: 'MANUAL', merchantCode: 'MANUAL'
      }

      await this.repo.insertAttempt({
        id: input.confirmationId, checkoutId, accountId: account?.id ?? 'MANUAL', provider: PROVIDER, environment: 'MANUAL', amountMinor, currency: 'COP', status: 'APPROVED', reference: randomBytes(8).toString('hex').toUpperCase(),
        qrValue: null, transactionId: null, failures: 0, failingSinceMs: null, lastCode: null, nextCheckAtMs: null, sealedPhone: null, reversalSentAtMs: null, createdAtMs: now, updatedAtMs: now
      }, transaction)
      await this.repo.insertReceipt(receipt, transaction)
      await this.deps.advances.receive(receipt, actor.id, now, transaction)
      await this.repo.log({ ...about, kind: 'MANUAL_CONFIRMED', detail: `${pesos(input.receivedMinor)} · ${reference || 'sin referencia'}` }, transaction)
      if (input.receivedMinor > left) await this.repo.raise({ ...about, kind: 'OVERPAYMENT', detail: `Llegaron ${pesos(input.receivedMinor)} y faltaban ${pesos(left)}: hay que devolverle ${pesos(input.receivedMinor - left)} al cliente` }, transaction)
      const paid = amountMinor === left

      stillMine(await this.repo.moveCheckout(checkoutId, 'OPEN', { nextSettleAtMs: paid ? now : null, updatedAtMs: now }, transaction))

      return paid
    }).catch(error => { throw isDuplicate(error) ? new WalletError('WALLET_REFERENCE_USED', REFERENCE_USED) : error })

    requireWallet(short === null, 'WALLET_PARTIAL_DISABLED', `${short ?? ''}. Este comercio no recibe abonos: devuelve ese pago desde Nequi y pide el valor completo.`)
    if (ready) await this.settle(checkoutId)

    return await this.must(checkoutId)
  }

  /** Otro QR para el saldo de un cobro abierto, con la venta que guardó el servidor: sirve aunque la caja se haya recargado. */
  async requestNext (checkoutId: string, requestedMinor?: bigint | null): Promise<CheckoutView> {
    const [account, { checkout }] = [await this.repo.activeAccount(), await this.must(checkoutId)]

    requireWallet(checkout.status === 'OPEN' && checkout.mode === 'VERIFIED', 'WALLET_NOT_READY', 'Este cobro ya terminó o no usa QR automático')
    requireWallet(account, 'WALLET_NOT_CONFIGURED', 'El comercio no ha configurado su cuenta')
    requireWallet(account.environment === this.deps.environment(), 'WALLET_ENVIRONMENT_MISMATCH', 'La cuenta configurada es de otro ambiente. No se generó ningún cobro.')
    walletPortion(JSON.parse(checkout.command), account.payId)

    return await this.requestQr(checkoutId, account, requestedMinor)
  }

  /** Un cobro que nunca recibió dinero ni tiene un QR vivo se puede reemplazar cuando cambia el carrito. */
  private async isUnused (checkoutId: string, transaction?: Tx): Promise<boolean> {
    const [attempts, receipts] = [await this.repo.attempts([checkoutId], transaction), await this.repo.receipts([checkoutId], transaction)]

    return !receipts.length && !attempts.some(attempt => LIVE_STATUSES.includes(attempt.status) || attempt.status === 'REVIEW')
  }

  private async discardUnused (checkoutId: string, actorId: string, transaction: Tx): Promise<boolean> {
    const at = this.now()

    await this.repo.lockCheckout(checkoutId, transaction)
    if (!await this.isUnused(checkoutId, transaction) || !await this.repo.moveCheckout(checkoutId, 'OPEN', { status: 'CANCELLED', updatedAtMs: at }, transaction)) return false
    await this.deps.stock.release(checkoutId, transaction)
    await this.repo.log({ kind: 'CHECKOUT_REPLACED', checkoutId, actorId, atMs: at }, transaction)

    return true
  }

  private async requestQr (checkoutId: string, account: WalletAccount, requestedMinor?: bigint | null): Promise<CheckoutView> {
    const at = this.now()
    const chargeable = await this.deps.methodIsWallet(account.payId)
    const attempt = await this.repo.transaction(async transaction => {
      const checkout = await this.repo.lockCheckout(checkoutId, transaction)
      const attempts = await this.repo.attempts([checkoutId], transaction)
      const left = outstanding(checkout!.walletTotalMinor, await this.repo.receipts([checkoutId], transaction))

      if (checkout!.status !== 'OPEN' || left <= ZERO || attempts.some(item => LIVE_STATUSES.includes(item.status))) return null
      requireWallet(!attempts.some(item => item.status === 'REVIEW'), 'WALLET_REVIEW_PENDING', 'Este cobro tiene un pago por verificar. Resuélvelo antes de generar otro QR.')
      requireWallet(chargeable, 'WALLET_METHOD_INVALID', METHOD_INVALID)
      requireWallet(requestedMinor == null || (requestedMinor > ZERO && requestedMinor <= left), 'WALLET_AMOUNT_INVALID', 'El importe supera el saldo de la venta')
      const next: WalletAttempt = {
        id: randomUUID(), checkoutId, accountId: account.id, provider: account.provider, environment: account.environment, amountMinor: requestedMinor ?? left, currency: 'COP', status: 'REQUESTING',
        reference: randomBytes(8).toString('hex').toUpperCase(), qrValue: null, transactionId: null, failures: 0, failingSinceMs: null, lastCode: null, nextCheckAtMs: at + REQUEST_STALE_MS,
        sealedPhone: null, reversalSentAtMs: null, createdAtMs: at, updatedAtMs: at
      }

      await this.repo.insertAttempt(next, transaction)

      return next
    }).catch(error => { if (isDuplicate(error)) return null; throw error })

    if (!attempt) return await this.must(checkoutId)
    // La red va fuera de la transacción: SQLite tiene un solo escritor y las demás cajas siguen vendiendo.
    const result = await (async () => await this.deps.gateway.generate(this.access(account), { reference: attempt.reference, amountMinor: attempt.amountMinor }))().catch(error => ({ kind: 'UNAVAILABLE' as const, code: codeOf(error) }))
    const now = this.now()
    const fail = async (failure: string): Promise<void> => {
      if (await this.repo.moveAttempt(attempt.id, ['REQUESTING'], { status: 'FAILED', lastCode: failure, nextCheckAtMs: null, updatedAtMs: now })) await this.repo.log({ kind: 'QR_FAILED', detail: failure, checkoutId, attemptId: attempt.id, actorId: SYSTEM, atMs: now })
    }

    // Sin un código propio no hay nada que el cliente pueda pagar: se cierra y se puede pedir otro.
    if (result.kind !== 'CREATED') await fail(result.code)
    else {
      await this.repo.transaction(async transaction => {
        await this.repo.lockCheckout(checkoutId, transaction)
        const shown = await this.repo.moveAttempt(attempt.id, ['REQUESTING'], { status: 'PENDING', qrValue: result.qrValue, transactionId: result.transactionId, nextCheckAtMs: now + nextPollDelay(0, 0), updatedAtMs: now }, transaction)

        await this.repo.log({ kind: shown ? 'QR_CREATED' : 'QR_DISCARDED', checkoutId, attemptId: attempt.id, actorId: SYSTEM, atMs: now }, transaction)
      }).catch(async error => {
        if (!isDuplicate(error)) throw error
        await fail('TRANSACTION_REUSED')
      })
      this.deps.wake?.(now)
    }

    return await this.must(checkoutId)
  }

  /**
   * Consulta al proveedor y aplica lo que diga. Repetirla es inocuo; `force` omite la espera entre consultas y `PERSON` la
   * reduce a `POLL_MS`: quien pulsa «Consultar» no ve un dato de hace minutos, y tocar varias veces no satura a Nequi.
   */
  async check (attemptId: string, force: boolean | 'PERSON' = false): Promise<void> {
    const attempt = await this.repo.attempt(attemptId)
    const at = this.now()

    if (attempt?.status === 'REQUESTING' && at - attempt.createdAtMs >= REQUEST_STALE_MS) {
      await this.repo.moveAttempt(attempt.id, ['REQUESTING'], { status: 'FAILED', lastCode: 'INTERRUPTED', nextCheckAtMs: null, updatedAtMs: at })

      return
    }
    if (!attempt?.qrValue || !isPolled(attempt)) return
    const age = at - attempt.createdAtMs

    if (attempt.environment !== this.deps.environment()) {
      if (await this.repo.moveAttempt(attempt.id, POLLED_STATUSES, { nextCheckAtMs: at + pollDelay(attempt, Math.max(age, SLOW_AFTER_MS + 1)) })) await this.repo.raise({ kind: 'ENVIRONMENT_MISMATCH', detail: `El intento es de ${attempt.environment}: no puede afectar ventas de este equipo`, checkoutId: attempt.checkoutId, attemptId, actorId: SYSTEM, atMs: at })

      return
    }
    const until = at + pollDelay(attempt, age)

    if (force === 'PERSON' ? !await this.repo.leaseManualCheck(attempt.id, at, POLL_MS, until) : !force && !await this.repo.leaseCheck(attempt.id, at, until)) return
    const account = await this.repo.account(attempt.accountId)

    requireWallet(account, 'WALLET_NOT_CONFIGURED', 'La cuenta del intento no existe')
    // El proceso murió entre marcar el envío y guardar la respuesta: nadie más lo sabrá, así que se avisa.
    const sentAtMs = attempt.reversalSentAtMs

    if (attempt.status === 'REVERSING' && sentAtMs !== null && at - sentAtMs >= REVERSAL_STALE_MS) {
      await this.repo.transaction(async transaction => {
        await this.repo.lockCheckout(attempt.checkoutId, transaction)
        const current = await this.repo.attempt(attemptId, transaction)

        if (current?.status !== 'REVERSING' || current.reversalSentAtMs !== sentAtMs || await this.repo.incidentExists({ attemptId, kinds: ['REVERSAL_UNCONFIRMED'], sinceMs: sentAtMs }, transaction)) return
        await this.repo.raise({ kind: 'REVERSAL_UNCONFIRMED', detail: 'Se envió el reverso y no quedó su respuesta. Verifica el movimiento en la cuenta.', checkoutId: attempt.checkoutId, attemptId, actorId: SYSTEM, atMs: at }, transaction)
      })
    }

    await this.applyStatus(attempt, account, await this.askStatus(attempt, attempt.qrValue))
  }

  /** El dinero dejó de estar en manos del comercio sin venta: termina también su anticipo. */
  private async moveMoney (where: { checkoutId?: string, attemptId?: string | string[] }, from: WalletReceipt['status'], status: 'REVERSED' | 'RESOLVED', actorId: string, now: number, transaction: Tx): Promise<void> {
    await this.deps.advances.close(await this.repo.receiptIds(where, from, transaction), actorId, now, transaction)
    await this.repo.moveReceipts(where, from, { status }, now, transaction)
  }

  /** El proveedor reportó este pago alguna vez, con o sin recibo. */
  private async paidSeen (attempt: WalletAttempt, transaction: Tx): Promise<boolean> {
    return (await this.repo.receipts([attempt.checkoutId], transaction)).some(receipt => receipt.attemptId === attempt.id) || await this.repo.incidentExists({ attemptId: attempt.id, kinds: PAID_INCIDENTS }, transaction)
  }

  /** Cierra un cobro en revisión cuando ya no queda dinero ni incidencia por resolver. */
  private async closeIfClear (checkoutId: string, now: number, transaction: Tx): Promise<void> {
    const [receipts, attempts] = [await this.repo.receipts([checkoutId], transaction), await this.repo.attempts([checkoutId], transaction)]

    if (receipts.some(receipt => receipt.status === 'HELD' || receipt.status === 'REVIEW') || attempts.some(item => item.status === 'REVIEW' || LIVE_STATUSES.includes(item.status))) return
    await this.repo.resolveEvents({ checkoutId, attemptId: null, kind: [...CHECKOUT_INCIDENTS] }, SYSTEM, 'No queda dinero pendiente', now, transaction)
    if (await this.repo.unresolved(checkoutId, transaction) === 0) await this.repo.moveCheckout(checkoutId, 'REVIEW', { status: 'CANCELLED', updatedAtMs: now }, transaction)
  }

  private async applyStatus ({ id: attemptId, checkoutId }: WalletAttempt, account: WalletAccount, status: ProviderStatus): Promise<void> {
    const now = this.now()
    const ready = await this.repo.transaction(async transaction => {
      const checkout = await this.repo.lockCheckout(checkoutId, transaction)
      const attempt = await this.repo.attempt(attemptId, transaction)

      if (!attempt || !isPolled(attempt)) return null
      const about = { checkoutId: attempt.checkoutId, attemptId, actorId: SYSTEM, atMs: now }
      const move = async (values: Partial<WalletAttempt>): Promise<void> => { stillMine(await this.repo.moveAttempt(attemptId, [attempt.status], { lastCode: status.code, updatedAtMs: now, ...values }, transaction)) }
      const settled = async (resolution: string): Promise<void> => { await this.repo.resolveEvents({ attemptId, kind: ['UNKNOWN_RESPONSE', 'UNCONFIRMED'] }, SYSTEM, resolution, now, transaction) }

      if (status.kind === 'PENDING') {
        await move({ failures: 0, failingSinceMs: null, ...(attempt.status === 'REVERSAL_REQUIRED' ? { status: 'PENDING' } : {}) })
        if (attempt.failures) {
          await settled('Nequi volvió a responder: sigue pendiente')
          await this.closeIfClear(checkoutId, now, transaction)
        }

        return null
      }
      if (status.kind === 'CANCELLED') {
        await move({ status: 'CANCELLED', nextCheckAtMs: null, sealedPhone: null })
        await this.moveMoney({ attemptId }, 'REVIEW', 'REVERSED', SYSTEM, now, transaction)
        await this.repo.resolveEvents({ attemptId }, SYSTEM, 'Nequi lo reporta cancelado', now, transaction)
        await this.repo.log({ ...about, kind: 'CANCELLED' }, transaction)
        await this.closeIfClear(attempt.checkoutId, now, transaction)

        return null
      }
      // La pausa la puso este equipo por el límite de solicitudes: no dice nada del pago.
      if (status.kind === 'UNAVAILABLE' && status.code === 'THROTTLED') return null
      if (status.kind === 'UNAVAILABLE' || status.kind === 'UNKNOWN') {
        const failures = attempt.failures + 1
        const since = attempt.failingSinceMs ?? now
        const unconfirmed = attempt.status === 'PENDING' && failures >= UNCONFIRMED_FAILURES && now - since >= UNCONFIRMED_MS

        await move({ failures, failingSinceMs: since, ...(unconfirmed ? { status: 'REVERSAL_REQUIRED' } : {}) })
        const detail = `Nequi respondió ${status.code}`

        // Un código que alguien ya revisó no vuelve a abrirse en cada consulta.
        if (status.kind === 'UNKNOWN' && !await this.repo.incidentExists({ attemptId, kinds: ['UNKNOWN_RESPONSE'], detail, byPerson: true }, transaction)) await this.repo.raise({ ...about, kind: 'UNKNOWN_RESPONSE', detail }, transaction)
        if (unconfirmed) await this.repo.raise({ ...about, kind: 'UNCONFIRMED', detail: `Sin confirmación (${status.code}). Procede solicitar el reverso.` }, transaction)

        return null
      }
      const recorded = (await this.repo.receipts([attempt.checkoutId], transaction)).some(receipt => receipt.attemptId === attemptId)
      const reused = !recorded && status.externalId !== null && (
        await this.repo.receiptExists(account.merchantCode, attempt.environment, status.externalId, transaction) ||
        // El mismo ingreso ya se confirmó a mano, en otro cobro o como pago de otra venta.
        await this.repo.referencesUsed(spellings(status.externalId), transaction) || await this.repo.paymentReferenceUsed(account.payId, spellings(status.externalId), transaction))
      const keep = async (state: WalletReceipt['status']): Promise<void> => {
        if (recorded || reused || !status.externalId || status.amountMinor === null) return
        const receipt = {
          id: randomUUID(), checkoutId: attempt.checkoutId, attemptId, externalId: status.externalId, amountMinor: status.amountMinor, status: state,
          saleId: null, salePaymentId: null, confirmedAtMs: now, confirmedBy: null, sessionId: checkout?.sessionId ?? null, environment: attempt.environment, merchantCode: account.merchantCode
        }

        await this.repo.insertReceipt(receipt, transaction)
        await this.deps.advances.receive(receipt, SYSTEM, now, transaction)
      }

      // Ya se pidió devolverlo: el dinero queda registrado para seguirlo, pero nunca cuenta para la venta.
      if (!CREDITABLE_STATUSES.includes(attempt.status)) {
        await move({ failures: 0, failingSinceMs: null })
        await keep('REVIEW')
        if (!recorded) await this.repo.raise({ ...about, kind: 'PAID_WHILE_REVERSING', detail: 'Nequi lo reporta pagado con un reverso solicitado: no se acreditó' }, transaction)

        return null
      }
      const problem = reused ? 'EXTERNAL_ID_REUSED' : evidenceProblem(status, attempt.amountMinor) ?? (attempt.status === 'RELEASED' || checkout?.status !== 'OPEN' ? 'LATE_PAYMENT' : null)

      await move({ status: problem ? 'REVIEW' : 'APPROVED', nextCheckAtMs: null, failures: 0, failingSinceMs: null })
      await keep(problem ? 'REVIEW' : 'HELD')
      if (problem) {
        await settled('Nequi respondió: el pago quedó en revisión')
        await this.repo.raise({ ...about, kind: problem, detail: PROBLEMS[problem] }, transaction)

        return null
      }
      await settled('Nequi confirmó el pago')
      await this.repo.log({ ...about, kind: 'APPROVED' }, transaction)
      if (outstanding(checkout!.walletTotalMinor, await this.repo.receipts([attempt.checkoutId], transaction)) > ZERO) return null
      // En el mismo commit que el dinero: si el proceso muere aquí, al volver se registra la venta.
      stillMine(await this.repo.moveCheckout(attempt.checkoutId, 'OPEN', { nextSettleAtMs: now, updatedAtMs: now }, transaction))

      return attempt.checkoutId
    }).catch(error => { if (error instanceof Superseded) return null; throw error })

    if (ready) await this.settle(ready)
  }

  /** Registra la venta con el caso de uso oficial. El recibo se aplica dentro de esa misma transacción. */
  async settle (checkoutId: string): Promise<void> {
    const checkout = await this.repo.checkout(checkoutId)

    if (checkout?.status !== 'OPEN' || outstanding(checkout.walletTotalMinor, await this.repo.receipts([checkoutId])) > ZERO) return
    const result = await this.deps.settler.settle(checkout, JSON.parse(checkout.operator) as WalletOperator).catch(error => ({ ok: false as const, message: safeError(error, 'No fue posible registrar la venta'), covered: false }))

    if (result.ok) return
    const now = this.now()
    const problem = result.message.slice(0, 300)

    await this.repo.transaction(async transaction => {
      const about = { checkoutId, actorId: SYSTEM, atMs: now, detail: problem }
      const locked = await this.repo.lockCheckout(checkoutId, transaction)

      if (!locked) return
      if (result.covered) {
        if (!await this.repo.moveCheckout(checkoutId, 'OPEN', { status: 'REVIEW', problem, nextSettleAtMs: null, updatedAtMs: now }, transaction)) return
        await this.deps.stock.release(checkoutId, transaction)
        await this.repo.moveReceipts({ checkoutId }, 'HELD', { status: 'REVIEW' }, now, transaction)
        await this.repo.resolveEvents({ checkoutId, kind: ['SETTLE_FAILED'] }, SYSTEM, 'La venta ya estaba pagada por otra vía', now, transaction)
        await this.repo.raise({ ...about, kind: 'SALE_ALREADY_PAID' }, transaction)

        return
      }
      const failures = locked.settleFailures + 1

      if (!await this.repo.moveCheckout(checkoutId, 'OPEN', { problem, settleFailures: failures, nextSettleAtMs: failures >= SETTLE_RETRIES ? null : now + 10_000 * 2 ** failures, updatedAtMs: now }, transaction)) return
      await this.repo.raise({ ...about, kind: 'SETTLE_FAILED' }, transaction)
    })
  }

  /** El dinero ya está; se vuelve a registrar la venta con la caja abierta de quien lo pide. */
  async retrySettlement (checkoutId: string, operator: WalletOperator, sessionId: string): Promise<CheckoutView> {
    const { checkout, outstandingMinor } = await this.must(checkoutId)

    requireWallet(checkout.status === 'OPEN' && outstandingMinor === ZERO, 'WALLET_NOT_READY', 'Este cobro no tiene una venta pendiente de registrar')
    const now = this.now()
    const command = JSON.stringify({ ...JSON.parse(checkout.command) as object, cashSessionId: sessionId })

    // Si mientras tanto se registró o se soltó, ya no hay nada que reintentar: se devuelve cómo quedó.
    if (await this.repo.moveCheckout(checkoutId, 'OPEN', { command, sessionId, operator: JSON.stringify(operator), operatorId: operator.id, settleFailures: 0, nextSettleAtMs: now, updatedAtMs: now })) {
      await this.repo.log({ kind: 'SETTLE_RETRIED', checkoutId, actorId: operator.id, atMs: now })
      await this.settle(checkoutId)
    }

    return await this.must(checkoutId)
  }

  /**
   * Deja de esperar el QR para cobrar de otra forma. No existe una cancelación publicada en la especificación: el código sigue
   * siendo pagable, así que se consulta una última vez y se vigila. `authority` es quien autoriza soltar sin confirmación, o
   * soltar un cobro ya pagado cuya venta no se pudo registrar: el dinero queda en revisión para devolverlo.
   */
  async release (checkoutId: string, actorId: string, authority: { reason: string } | null = null): Promise<CheckoutView> {
    const live = (await this.must(checkoutId)).attempts.find(attempt => LIVE_STATUSES.includes(attempt.status))

    if (live) await this.check(live.id, true)
    let current = await this.must(checkoutId)

    // Pagado y sin ningún intento de registrar la venta: primero se intenta, porque es lo que el cliente pagó.
    if (authority && current.checkout.status === 'OPEN' && current.outstandingMinor === ZERO && current.checkout.settleFailures === 0) {
      await this.settle(checkoutId)
      current = await this.must(checkoutId)
    }
    if (current.checkout.status !== 'OPEN' || (current.outstandingMinor === ZERO && !authority)) return current
    const paid = current.outstandingMinor === ZERO
    const attempt = current.attempts.find(item => LIVE_STATUSES.includes(item.status))

    requireWallet(attempt?.status !== 'REVERSING', 'WALLET_REVERSING', 'Hay un reverso en curso. Espera su resultado.')
    requireWallet(authority || !attempt || (attempt.status === 'PENDING' && attempt.failures === 0), 'WALLET_UNCONFIRMED', 'Nequi no responde y el cliente pudo haber pagado. Alguien con permiso para aprobar finanzas debe autorizar cobrar de otra forma.')
    const now = this.now()

    await this.repo.transaction(async transaction => {
      await this.repo.lockCheckout(checkoutId, transaction)
      const held = (await this.repo.receipts([checkoutId], transaction)).some(receipt => receipt.status === 'HELD')
      const review = (await this.repo.attempts([checkoutId], transaction)).some(item => item.status === 'REVIEW')

      if (attempt && !await this.repo.moveAttempt(attempt.id, [attempt.status], attempt.qrValue ? { status: 'RELEASED', updatedAtMs: now } : { status: 'FAILED', nextCheckAtMs: null, updatedAtMs: now }, transaction)) {
        throw new WalletError('WALLET_CHANGED', 'El cobro cambió mientras lo soltabas. Revisa su estado.')
      }
      // Con las filas recién leídas bajo el turno de escritura: un pago que llegó entre tanto no se pierde.
      if (!await this.repo.moveCheckout(checkoutId, 'OPEN', { status: held || review ? 'REVIEW' : 'CANCELLED', updatedAtMs: now, nextSettleAtMs: null }, transaction)) throw new WalletError('WALLET_CHANGED', 'El cobro cambió mientras lo soltabas. Revisa su estado.')
      await this.deps.stock.release(checkoutId, transaction)
      await this.repo.log({ kind: 'RELEASED', detail: authority?.reason.slice(0, 300) ?? null, checkoutId, attemptId: attempt?.id ?? null, actorId, atMs: now }, transaction)
      if (held) {
        await this.repo.moveReceipts({ checkoutId }, 'HELD', { status: 'REVIEW' }, now, transaction)
        await this.repo.resolveEvents({ checkoutId, kind: ['SETTLE_FAILED'] }, actorId, 'Se soltó el cobro: el dinero quedó por devolver', now, transaction)
        await this.repo.raise({ kind: 'PARTIAL_FUNDS', detail: paid ? 'El cliente pagó todo y la venta no se pudo registrar: hay que devolverle el dinero' : 'La venta se soltó con un abono recibido: hay que devolverlo o usarlo', checkoutId, actorId, atMs: now }, transaction)
      }
    })

    return await this.must(checkoutId)
  }

  /** Contingencia de Nequi: exige el celular de quien pagó, dato que la consulta de estado no entrega. */
  async requestReversal (attemptId: string, actorId: string, phone: string): Promise<CheckoutView> {
    requireWallet(/^3\d{9}$/.test(phone), 'WALLET_PHONE_INVALID', 'Escribe el celular Nequi de quien pagó: 10 dígitos que empiezan por 3')
    const known = await this.repo.attempt(attemptId)

    requireWallet(known?.qrValue, 'WALLET_ATTEMPT_NOT_FOUND', 'El intento no existe')
    requireWallet(known.environment === this.deps.environment(), 'WALLET_ENVIRONMENT_MISMATCH', 'El intento es de otro ambiente')
    // Sin claves que se puedan abrir no hay a quién pedirlo: se rechaza antes de cambiar el estado.
    await this.accesses(known)
    const sealedPhone = this.deps.vault.seal(`wallet-phone:${attemptId}`, phone)

    // Persistido antes de llamar: sin red, la solicitud sobrevive al cierre de la aplicación.
    await this.repo.transaction(async transaction => {
      const now = this.now()

      await this.repo.lockCheckout(known.checkoutId, transaction)
      const attempt = await this.repo.attempt(attemptId, transaction)

      requireWallet(attempt, 'WALLET_ATTEMPT_NOT_FOUND', 'El intento no existe')
      if (attempt.status === 'APPROVED') {
        const [checkout, receipts] = [await this.repo.checkout(attempt.checkoutId, transaction), await this.repo.receipts([attempt.checkoutId], transaction)]

        requireWallet(checkout?.saleId === null && receipts.some(receipt => receipt.attemptId === attemptId && receipt.status === 'REVIEW'), 'WALLET_APPLIED', 'Este pago ya cuenta para la venta. Usa la devolución de la venta.')
      } else requireWallet(['REVERSAL_REQUIRED', 'REVIEW', 'REVERSING'].includes(attempt.status), 'WALLET_NOT_REVERSIBLE', 'Este intento no requiere un reverso')
      requireWallet(attempt.status !== 'REVERSING' || attempt.reversalSentAtMs === null || now - attempt.reversalSentAtMs >= REVERSAL_STALE_MS ||
        await this.repo.incidentExists({ attemptId, kinds: ['REVERSAL_UNCONFIRMED'], open: true }, transaction), 'WALLET_REVERSING', 'Ya se envió un reverso y Nequi aún no responde. Espera su resultado.')
      requireWallet(await this.repo.moveAttempt(attemptId, [attempt.status], { status: 'REVERSING', sealedPhone, reversalSentAtMs: null, nextCheckAtMs: now, updatedAtMs: now }, transaction, { reversalSentAtMs: attempt.reversalSentAtMs }), 'WALLET_CHANGED', 'El intento cambió. Revisa su estado.')
      // La duda del envío anterior termina aquí; si quedara abierta permitiría un tercero mientras este viaja.
      await this.repo.resolveEvents({ attemptId, kind: ['REVERSAL_UNCONFIRMED', 'REVERSAL_REJECTED'] }, actorId, 'Se solicitó el reverso otra vez', now, transaction)
      await this.repo.log({ kind: 'REVERSAL_REQUESTED', checkoutId: attempt.checkoutId, attemptId, actorId, atMs: now }, transaction)
    }).catch(error => { throw isDuplicate(error) ? new WalletError('WALLET_REVERSING', 'Hay otro QR de este cobro sin terminar. Espera su resultado antes de reversar este.') : error })
    await this.sendReversal(attemptId)

    return await this.must(known.checkoutId)
  }

  /** Una sola solicitud en vuelo. Si pudo ejecutarse y no hubo respuesta, no se repite sin una persona. */
  async sendReversal (attemptId: string): Promise<void> {
    const attempt = await this.repo.attempt(attemptId)

    if (attempt?.status !== 'REVERSING' || attempt.reversalSentAtMs !== null || !attempt.sealedPhone || !attempt.qrValue || attempt.environment !== this.deps.environment()) return
    const { qrValue } = attempt
    // Las claves se abren antes de marcar el envío: un fallo local no debe parecer un reverso sin respuesta.
    const accesses = await this.accesses(attempt)
    const phone = this.deps.vault.open(`wallet-phone:${attemptId}`, attempt.sealedPhone)
    const status = await this.askStatus(attempt, qrValue)

    // Ya cancelado: no hay nada que enviar. Pagado: queda su recibo en revisión, sin acreditar, y se envía el reverso.
    if (status.kind === 'PAID' || status.kind === 'CANCELLED') await this.applyStatus(attempt, (await this.repo.account(attempt.accountId))!, status)
    if (status.kind === 'PENDING' && await this.withdrawUnpaid(attempt)) return
    const receipt = (await this.repo.receipts([attempt.checkoutId])).find(item => item.attemptId === attemptId)
    const amountMinor = receipt?.amountMinor ?? (status.kind === 'PAID' ? status.amountMinor : null) ?? attempt.amountMinor
    const sentAtMs = this.now()
    const mine = { reversalSentAtMs: sentAtMs }

    if (!await this.repo.moveAttempt(attemptId, ['REVERSING'], { ...mine, updatedAtMs: sentAtMs }, undefined, { reversalSentAtMs: null })) return
    let result: ReverseResult = { kind: 'NOT_SENT', code: 'NO_ACCESS' }

    // Unas claves rechazadas no ejecutaron nada: solo entonces se prueba con las vigentes del mismo comercio.
    for (const access of accesses) {
      result = await this.deps.gateway.reverse(access, { qrValue, amountMinor, phone }).catch((): ReverseResult => ({ kind: 'UNCERTAIN', code: 'INTERNAL' }))
      if (result.kind !== 'REJECTED' || !UNAUTHORIZED.test(result.code)) break
    }
    const { kind, code } = result
    const at = this.now()
    const about = { checkoutId: attempt.checkoutId, attemptId, actorId: SYSTEM, atMs: at }

    await this.repo.transaction(async transaction => {
      await this.repo.lockCheckout(attempt.checkoutId, transaction)
      if (kind === 'REVERSED') {
        // Confirmado por Nequi: vale aunque el intento se haya movido mientras respondía.
        if (!await this.repo.moveAttempt(attemptId, ['REVERSING', 'REVIEW', 'RELEASED'], { status: 'REVERSED', lastCode: code, nextCheckAtMs: null, sealedPhone: null, updatedAtMs: at }, transaction)) return
        await this.moveMoney({ attemptId }, 'REVIEW', 'REVERSED', SYSTEM, at, transaction)
        await this.repo.resolveEvents({ attemptId }, SYSTEM, 'Nequi confirmó el reverso', at, transaction)
        await this.repo.log({ ...about, kind: 'REVERSED' }, transaction)
        await this.closeIfClear(attempt.checkoutId, at, transaction)

        return
      }
      const next = kind === 'NOT_SENT' ? { reversalSentAtMs: null, nextCheckAtMs: at + nextPollDelay(0, 3) } : kind === 'UNCERTAIN' ? {} : { status: 'REVIEW' as const, sealedPhone: null, nextCheckAtMs: at + nextPollDelay(0, 0) }

      // Solo la respuesta del envío vigente cambia el estado: una tardía no pisa a la solicitud siguiente.
      if (!await this.repo.moveAttempt(attemptId, ['REVERSING'], { ...next, lastCode: code, updatedAtMs: at }, transaction, mine) || kind === 'NOT_SENT') return
      await this.repo.resolveEvents({ attemptId, kind: ['UNCONFIRMED'] }, SYSTEM, 'Se solicitó el reverso', at, transaction)
      await this.repo.raise(kind === 'UNCERTAIN'
        ? { ...about, kind: 'REVERSAL_UNCONFIRMED', detail: `Se envió el reverso y no hubo respuesta (${code}). Verifica el movimiento en la cuenta.` }
        : { ...about, kind: 'REVERSAL_REJECTED', detail: `Nequi rechazó el reverso (${code})` }, transaction)
    })
  }

  /** Nequi dice que sigue pendiente y nunca lo reportó pagado: no hay dinero que devolver. Se suelta y se vigila; si lo pagan, queda en revisión. */
  private async withdrawUnpaid ({ id: attemptId, checkoutId }: WalletAttempt): Promise<boolean> {
    return await this.repo.transaction(async transaction => {
      await this.repo.lockCheckout(checkoutId, transaction)
      const attempt = await this.repo.attempt(attemptId, transaction)
      const now = this.now()

      if (!attempt || await this.paidSeen(attempt, transaction)) return false
      if (!await this.repo.moveAttempt(attemptId, ['REVERSING'], { status: 'RELEASED', lastCode: 'NOT_PAID', failures: 0, failingSinceMs: null, sealedPhone: null, updatedAtMs: now }, transaction, { reversalSentAtMs: null })) return false
      await this.repo.resolveEvents({ attemptId }, SYSTEM, 'Nequi respondió: el cliente no ha pagado, no hay nada que reversar', now, transaction)
      await this.repo.log({ kind: 'REVERSAL_NOT_NEEDED', checkoutId: attempt.checkoutId, attemptId, actorId: SYSTEM, atMs: now }, transaction)
      await this.closeIfClear(attempt.checkoutId, now, transaction)

      return true
    })
  }

  /** Cierra una incidencia con quién y por qué. No acredita ventas ni mueve dinero: el intento cambia con su última incidencia de dinero. */
  async resolveIncident (eventId: string, actorId: string, resolution: string): Promise<void> {
    const text = resolution.trim().slice(0, 300)

    requireWallet(text.length >= 5, 'WALLET_RESOLUTION_REQUIRED', 'Explica cómo se resolvió')
    await this.repo.transaction(async transaction => {
      const found = await this.repo.event(eventId, transaction)

      if (found?.checkoutId) await this.repo.lockCheckout(found.checkoutId, transaction)
      // Releída con el turno: otra persona o el proceso de fondo pudo cerrarla mientras se esperaba.
      const event = await this.repo.event(eventId, transaction)
      const attempt = event?.attemptId ? await this.repo.attempt(event.attemptId, transaction) : null
      const now = this.now()

      requireWallet(event?.incident && event.resolvedAtMs === null, 'WALLET_INCIDENT_NOT_FOUND', 'La incidencia no existe o ya se cerró')
      requireWallet(event.kind !== 'SETTLE_FAILED', 'WALLET_NOT_READY', 'El dinero ya entró: vuelve a registrar la venta')
      const secondary = SECONDARY_INCIDENTS.includes(event.kind)
      // Un reverso que viaja no se decide a mano: antes tiene que haberse quedado sin respuesta.
      const undecided = attempt?.status === 'REVERSAL_REQUIRED' || (attempt?.status === 'REVERSING' &&
        !(attempt.reversalSentAtMs !== null && await this.repo.incidentExists({ attemptId: attempt.id, kinds: ['REVERSAL_UNCONFIRMED'], sinceMs: attempt.reversalSentAtMs }, transaction)))

      requireWallet(secondary || !undecided, 'WALLET_UNCONFIRMED', 'El pago sigue sin confirmar: solicita el reverso o espera la respuesta de Nequi')
      await this.repo.resolveEvents({ id: eventId }, actorId, text, now, transaction)
      if (attempt && !secondary && (await this.repo.openIncidentKinds(attempt.id, transaction)).every(kind => SECONDARY_INCIDENTS.includes(kind))) {
        const paid = await this.paidSeen(attempt, transaction)
        // Sin pago ni cancelación confirmados el código aún podría cobrarse: se sigue vigilando.
        const open = attempt.status === 'REVIEW' || attempt.status === 'REVERSING'

        requireWallet(!open || await this.repo.moveAttempt(attempt.id, [attempt.status], { status: paid ? 'FAILED' : 'RELEASED', lastCode: 'RESOLVED', nextCheckAtMs: paid ? null : now, sealedPhone: null, updatedAtMs: now }, transaction), 'WALLET_CHANGED', 'El intento cambió. Revisa su estado.')
        if (paid) await this.moveMoney({ attemptId: attempt.id }, 'REVIEW', 'RESOLVED', actorId, now, transaction)
      } else if (event.checkoutId && CHECKOUT_INCIDENTS.includes(event.kind)) {
        // Solo los pagos retenidos por esa venta; el que tiene reverso o incidencia propia se resuelve con la suya.
        const approved = (await this.repo.attempts([event.checkoutId], transaction)).filter(item => item.status === 'APPROVED').map(item => item.id)

        await this.moveMoney({ checkoutId: event.checkoutId, attemptId: approved }, 'REVIEW', 'RESOLVED', actorId, now, transaction)
      }
      if (event.checkoutId) await this.closeIfClear(event.checkoutId, now, transaction)
    })
  }

  /** Una pasada del proceso de fondo: lo vencido, sin importar qué pantalla lo inició. */
  async sweep (onError: (error: unknown) => void, limit = 25): Promise<void> {
    for (const id of await this.repo.clearableCheckouts()) {
      try {
        await this.repo.transaction(async transaction => {
          await this.repo.lockCheckout(id, transaction)
          await this.closeIfClear(id, this.now(), transaction)
        })
      } catch (error) { onError(error) }
    }
    // Primero las ventas ya pagadas. Un cobro con problemas no detiene los demás.
    for (const id of await this.repo.dueSettlements(this.now(), limit)) {
      try { await this.settle(id) } catch (error) { onError(error) }
    }
    for (const id of await this.repo.dueAttempts(this.now(), limit)) {
      try { await this.sendReversal(id) } catch (error) { onError(error) }
      try { await this.check(id) } catch (error) { onError(error) }
    }
    await this.freeIdle(onError, limit)
  }

  /**
   * Cobros que nadie terminó: sin dinero se sueltan y devuelven su inventario (un QR automático se sigue vigilando); con un abono
   * se conservan y se avisa, porque el cliente ya pagó una parte.
   */
  private async freeIdle (onError: (error: unknown) => void, limit: number): Promise<void> {
    const now = this.now()
    const before = now - (await this.repo.settings()).holdMinutes * 60_000

    for (const id of await this.repo.idleCheckouts(before, limit)) {
      try {
        const { attempts, receipts } = await this.must(id)
        const held = receipts.some(receipt => receipt.status === 'HELD')

        // Una vez por cobro: cerrarla no la vuelve a abrir en la siguiente pasada.
        if (held && !await this.repo.everRaised(id, 'PARTIAL_STALE')) await this.repo.raise({ kind: 'PARTIAL_STALE', detail: 'El cliente abonó y la venta sigue sin terminar. Cobra el saldo o suelta el cobro para devolverle el dinero.', checkoutId: id, actorId: SYSTEM, atMs: now })
        else if (!held && attempts.every(attempt => attempt.createdAtMs <= before)) await this.release(id, SYSTEM)
      } catch (error) { if (!(error instanceof WalletError)) onError(error) }
    }
  }
}

const REFERENCE_USED = 'Esa referencia ya se usó en otro pago confirmado. Busca en Nequi el movimiento de esta venta.'
const pesos = (minor: bigint): string => `$${(minor / BigInt(100)).toLocaleString('es-CO')}${minor % BigInt(100) ? `,${(minor % BigInt(100)).toString().padStart(2, '0')}` : ''}`
const PROBLEMS: Record<string, string> = {
  EXTERNAL_ID_REUSED: 'Ese pago ya se acreditó en otro cobro',
  EXTERNAL_ID_MISSING: 'Nequi lo reporta pagado sin identificador financiero',
  AMOUNT_MISMATCH: 'El valor pagado no coincide con el solicitado',
  LATE_PAYMENT: 'El cliente pagó un QR que la caja ya había soltado: hay que devolverlo'
}
