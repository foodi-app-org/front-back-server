/** @jest-environment node */
import { createTenantSandbox } from './support/tenant-sandbox'

/**
 * Correcciones de caja con la base real: revertir un movimiento con la caja abierta o ya cerrada, pagar al domiciliario
 * y deshacerlo, volver a contar, y repetir o cambiar cada paso del turno. Afirma saldos, arqueos y asientos.
 */
const STORE = 'store-cash-corr'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(180_000)

const ops = (actor = cashier) => require('../main/factories/cash-services.factory').CashServicesTenantFactory(actor).operations
const context = { restaurant: STORE, User: { id: cashier.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } }

describe('Correcciones de caja — integración SQLite', () => {
  let cashMethodId: string
  let productId: string
  let sequence = 0
  const key = (): string => `cc-key-${String(++sequence).padStart(4, '0')}`
  const t = (name: string) => `\`${sandbox.db.tenant}.${name}\``
  const sql = async <T>(text: string, replacements: Record<string, unknown> = {}) => await sandbox.db.connect().query(text, { replacements, type: 'SELECT' }) as T[]
  const count = async (table: string): Promise<number> => Number((await sql<{ n: number }>(`SELECT COUNT("id") AS "n" FROM ${t(table)}`))[0].n)
  /** Débito − crédito en centavos por cuenta, sin las cuentas en cero. */
  const accounts = async (): Promise<Record<string, number>> => Object.fromEntries((await sql<{ code: string, net: number }>(
    `SELECT a."code" AS "code", SUM(l."debitMinor" - l."creditMinor") AS "net" FROM ${t('journal_entry_lines')} l JOIN ${t('accounting_accounts')} a ON a."id" = l."accountId" GROUP BY a."code"`)).map(row => [row.code, Number(row.net)] as const).filter(([, net]) => net !== 0))
  const change = (from: Record<string, number>, to: Record<string, number>): Record<string, number> =>
    Object.fromEntries([...new Set([...Object.keys(from), ...Object.keys(to)])].sort().map(code => [code, (to[code] ?? 0) - (from[code] ?? 0)] as const).filter(([, net]) => net !== 0))
  const box = async (id: string) => await ops().getSession(id)
  const cashOf = async (id: string) => Number((await box(id)).expectedBalanceMinor)
  const saveRegister = async (code: string, extra: Record<string, unknown> = {}) => await ops().saveRegister({ code, name: code, defaultFloat: '50000.00', minimumFloat: '0.00', closingTolerance: '0.00', blindCountRequired: false, active: true, ...extra })
  const fifty = (quantity = 1) => [{ denominationMinor: '5000000', quantity }]
  const openArgs = (registerId: string, extra: Record<string, unknown> = {}) => ({ registerId, details: fifty(), source: 'TREASURY', reference: 'Fondo', idempotencyKey: key(), selectedPaymentMethodIds: [cashMethodId], ...extra })
  const openBox = async (code: string, actor = cashier): Promise<string> => (await ops(actor).open(openArgs((await saveRegister(code)).id))).id
  /** Arqueo exacto con billetes y monedas de lo que la caja espera, y cierre. */
  const exact = (minor: number) => {
    let rest = minor

    return ['5000000', '1000000', '100000', '10000'].map(denominationMinor => { const quantity = Math.floor(rest / Number(denominationMinor))

 rest %= Number(denominationMinor)

 return { denominationMinor, quantity } })
  }
  const closeBox = async (id: string, actor = cashier) => {
    await ops(actor).begin(id, (await box(id)).version)
    await ops(actor).count({ sessionId: id, phase: 'CLOSING', version: (await box(id)).version, details: exact(await cashOf(id)), idempotencyKey: key() })
    await ops(actor).finalize({ sessionId: id, version: (await box(id)).version, retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: key() })
  }
  const move = async (sessionId: string, type: string, amount: string, extra: Record<string, unknown> = {}) => await ops().move({ sessionId, type, amount, reason: 'Prueba', reference: 'R-1', idempotencyKey: key(), ...extra })
  const undo = (movement: { id: string, sessionId: string }, extra: Record<string, unknown> = {}, actor = cashier) =>
    ops(actor).reverse({ sessionId: movement.sessionId, movementId: movement.id, reason: 'Mal digitado', idempotencyKey: key(), ...extra })
  const sell = async (ref: string, extra: Record<string, unknown> = {}, total = '20000.00') => {
    const result = await require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers.Mutation.registerSalesStore(null, {
      input: [{ pId: productId, shoppingCartRefCode: `CART-${ref}`, refCodePid: `REF-${ref}`, cantProducts: 1, comments: '', dataExtra: [], dataOptional: [] }],
      pCodeRef: ref, shoppingCartRefCode: `CART-${ref}`, payId: cashMethodId, change: 0, tip: 0, valueDelivery: 0, totalProductsPrice: 20000,
      paymentInput: { methodId: cashMethodId, amountApplied: total, cashTendered: total, expectedChange: '0.00', idempotencyKey: `pay-${ref}`, confirmed: true }, ...extra
    }, context)

    expect({ success: result.success, message: result.message }).toMatchObject({ success: true })
  }

  beforeAll(async () => {
    await sandbox.setup()
    const methods = await require('../main/factories/cash-services.factory').CashServicesTenantFactory(cashier).financialMethodReader.findAll(STORE)

    cashMethodId = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH').payId
    productId = String((await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pName: 'Almuerzo', pCode: 'ALM', ProPrice: 20000, pState: 1, idStore: STORE, manageStock: true, stock: 50 })).get('pId'))
  })
  afterAll(async () => { await sandbox.teardown() })

  describe('revertir un movimiento escrito a mano', () => {
    it.each([['EXPENSE', 1], ['MANUAL_OUT', 1], ['MANUAL_IN', -1]])('%s detectado tras cerrar: se corrige una vez en la caja abierta de quien corrige, sin tocar el arqueo', async (type, sign) => {
      const old = await openBox(`OLD-${type}`)
      const before = await accounts()
      const movement = await move(old, type, '5000.00')
      const posted = change(before, await accounts())

      expect(Object.values(posted).map(Math.abs)).toEqual([500_000, 500_000])
      await closeBox(old)
      const mine = await openBox(`NEW-${type}`)
      const frozen = await box(old)
      const entries = await count('journal_entries')
      const total = await count('cash_movements')

      await expect(undo(movement)).rejects.toMatchObject({ code: 'CASH_RETURN_SESSION_REQUIRED' })
      await expect(undo(movement, { returnSessionId: old })).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN' })
      await expect(undo(movement, { returnSessionId: mine }, supervisor)).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
      await expect(undo(movement, { returnSessionId: mine, reason: '  ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      expect([await count('journal_entries'), await count('cash_movements'), await cashOf(mine)]).toEqual([entries, total, 5_000_000])

      const books = await accounts()
      const request = { returnSessionId: mine, idempotencyKey: key() }
      const reversal = await undo(movement, request)

      expect(reversal).toMatchObject({ type: 'REVERSAL', direction: sign > 0 ? 'IN' : 'OUT', sessionId: mine, originalMovementId: movement.id, reason: 'Mal digitado', amountMinor: '500000' })
      // Repetir el envío devuelve el mismo; con otra clave se rechaza: nunca hay dos.
      expect(await undo(movement, request)).toMatchObject({ id: reversal.id })
      await expect(undo(movement, { returnSessionId: mine })).rejects.toMatchObject({ code: 'CASH_MOVEMENT_ALREADY_REVERSED' })
      expect(await cashOf(mine)).toBe(5_000_000 + sign * 500_000)
      expect(await box(old)).toEqual(frozen)
      expect([await count('journal_entries'), await count('cash_movements')]).toEqual([entries + 1, total + 1])
      // El asiento es el inverso exacto del original, contra su misma contrapartida; la caja nueva cierra cuadrada.
      expect(change(books, await accounts())).toEqual(Object.fromEntries(Object.entries(posted).map(([code, net]) => [code, -net])))
      await closeBox(mine)
    })

    it('propina pagada: al revertirla tras el cierre vuelve a deberse y se puede pagar de nuevo', async () => {
      const old = await openBox('TIP-OLD')

      await sell('S-TIP', { cashSessionId: old, tip: 3000 }, '23000.00')
      const owed = await accounts()
      const paid = await move(old, 'TIP_PAYOUT', '3000.00')

      await closeBox(old)
      const mine = await openBox('TIP-NEW')

      await expect(move(mine, 'TIP_PAYOUT', '1000.00')).rejects.toMatchObject({ code: 'TIP_PAYOUT_EXCEEDS_PAYABLE' })
      await undo(paid, { returnSessionId: mine })
      expect(await cashOf(mine)).toBe(5_300_000)
      expect((await accounts())['28150501']).toBe(owed['28150501'])
      expect(await move(mine, 'TIP_PAYOUT', '3000.00')).toMatchObject({ type: 'TIP_PAYOUT' })
      await expect(move(mine, 'TIP_PAYOUT', '50.00')).rejects.toMatchObject({ code: 'TIP_PAYOUT_EXCEEDS_PAYABLE' })
      await closeBox(mine)
    })

    it('caja abierta: va a la misma caja; en cierre, de otra persona, de otra sesión o una entrada ya gastada se rechaza', async () => {
      const first = await openBox('REV-A')
      const second = await openBox('REV-B')
      const movement = await move(first, 'EXPENSE', '2000.00')
      const income = await move(second, 'MANUAL_IN', '4000.00')
      const total = await count('cash_movements')

      await expect(undo(movement, {}, supervisor)).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
      await expect(undo({ ...movement, sessionId: second })).rejects.toMatchObject({ code: 'INVALID_REVERSAL' })
      await expect(undo(movement, { returnSessionId: second })).rejects.toMatchObject({ code: 'CASH_RETURN_SESSION_OPEN' })
      await move(second, 'MANUAL_OUT', '53000.00')
      await expect(undo(income)).rejects.toMatchObject({ code: 'INSUFFICIENT_DRAWER' })
      expect(await count('cash_movements')).toBe(total + 1)
      expect(await undo(movement)).toMatchObject({ sessionId: first, direction: 'IN' })
      await expect(undo(movement)).rejects.toMatchObject({ code: 'CASH_MOVEMENT_ALREADY_REVERSED' })
      expect(await cashOf(first)).toBe(5_000_000)
      const late = await move(first, 'EXPENSE', '1000.00')

      await ops().begin(first, (await box(first)).version)
      await expect(undo(late)).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN' })
      expect(await cashOf(first)).toBe(4_900_000)
    })

    it('importe cero, negativo o que no se puede entregar en efectivo no se registra', async () => {
      const id = await openBox('AMOUNTS')
      const total = await count('cash_movements')

      for (const amount of ['0.00', '-100.00', '10.33', 'abc']) await expect(move(id, 'EXPENSE', amount)).rejects.toThrow()
      expect([await count('cash_movements'), await cashOf(id)]).toEqual([total, 5_000_000])
    })
  })

  describe('pago al domiciliario', () => {
    let session: string
    const pay = (amount: string, extra: Record<string, unknown> = {}, actor = cashier) =>
      ops(actor).payout({ sessionId: session, saleReference: 'S-DOM', amount, reason: 'Entrega', reference: 'Recibo 1', idempotencyKey: key(), confirmed: true, ...extra })
    const owed = async () => (await accounts())['28150502'] ?? 0

    beforeAll(async () => {
      session = await openBox('DOM')
      const delivery = require('../../delivery/main/factories/delivery-services.factory').DeliveryServicesTenantFactory(STORE)
      const method = await delivery.createMethod.execute({ code: 'DOMI', name: 'Domiciliario', mode: 'THIRD_PARTY_COLLECTED', defaultFeeMinor: null, allowFeeOverride: true, active: true }, cashier.id)

      await sell('S-DOM', { cashSessionId: session, valueDelivery: 6000, delivery: { methodId: method.id, customerFee: '6000.00', providerName: 'Moto Express', expectedRevision: method.revision }, expectedCheckoutTotal: '26000.00' }, '26000.00')
      await sell('S-SIN', { cashSessionId: session })
    })

    it('paga por partes hasta lo recaudado, repite sin duplicar y nunca paga de más', async () => {
      expect(await owed()).toBe(-600_000)
      const start = await cashOf(session)
      const entries = await count('journal_entries')

      await expect(pay('7000.00')).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      await expect(pay('0.00')).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      await expect(pay('1000.00', { confirmed: false })).rejects.toMatchObject({ code: 'PAYOUT_CONFIRMATION_REQUIRED' })
      await expect(pay('1000.00', { saleReference: 'NO-HAY' })).rejects.toMatchObject({ code: 'DELIVERY_NOT_FOUND' })
      await expect(pay('1000.00', { saleReference: 'S-SIN' })).rejects.toThrow()
      await expect(pay('1000.00', {}, supervisor)).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
      expect([await count('journal_entries'), await cashOf(session)]).toEqual([entries, start])
      const idempotencyKey = key()
      const first = await pay('4000.00', { idempotencyKey })

      expect(first).toMatchObject({ type: 'DELIVERY_PAYOUT', direction: 'OUT', amountMinor: '400000' })
      expect(await pay('4000.00', { idempotencyKey })).toMatchObject({ id: first.id })
      await expect(pay('3000.00', { idempotencyKey })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
      // Otra persona ya pagó una parte: lo pendiente son 2.000.
      await expect(pay('3000.00')).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      expect([await owed(), await cashOf(session), await count('journal_entries')]).toEqual([-200_000, start - 400_000, entries + 1])
    })

    it('revertirlo restituye lo pendiente, y después tampoco se paga de más', async () => {
      const start = await cashOf(session)
      const movement = (await ops().movements(session)).find((row: { type: string }) => row.type === 'DELIVERY_PAYOUT')

      expect(await undo(movement)).toMatchObject({ type: 'REVERSAL', direction: 'IN', amountMinor: '400000', originalMovementId: movement.id })
      await expect(undo(movement)).rejects.toMatchObject({ code: 'CASH_MOVEMENT_ALREADY_REVERSED' })
      expect([await owed(), await cashOf(session)]).toEqual([-600_000, start + 400_000])
      await expect(pay('6050.00')).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      await pay('6000.00')
      await expect(pay('50.00')).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      expect([await owed(), await cashOf(session)]).toEqual([0, start - 200_000])
    })

    it('tras cerrar la caja se corrige en la caja abierta de quien corrige', async () => {
      const paid = (await ops().movements(session)).filter((row: { type: string }) => row.type === 'DELIVERY_PAYOUT').pop()

      await closeBox(session)
      const frozen = await box(session)
      const mine = await openBox('DOM-2')

      await undo(paid, { returnSessionId: mine })
      expect([await owed(), await cashOf(mine)]).toEqual([-600_000, 5_600_000])
      expect(await box(session)).toEqual(frozen)
      await pay('6000.00', { sessionId: mine })
      await expect(pay('50.00', { sessionId: mine })).rejects.toMatchObject({ code: 'PAYOUT_EXCEEDS_DUE' })
      expect(await owed()).toBe(0)
    })
  })

  describe('la caja y su turno', () => {
    it('editar una caja: cambia, rechaza la revisión vieja, los datos inválidos y el código repetido, y desactiva', async () => {
      const register = await saveRegister('EDIT')
      const edit = (extra: Record<string, unknown>) => saveRegister('EDIT', { id: register.id, expectedRevision: 1, ...extra })

      expect(await edit({ name: 'Barra' })).toMatchObject({ id: register.id, name: 'Barra', revision: 2 })
      await expect(edit({ name: 'Otra' })).rejects.toMatchObject({ code: 'REGISTER_CHANGED' })
      await expect(edit({ expectedRevision: 2, minimumFloat: '60000.00' })).rejects.toMatchObject({ code: 'INVALID_REGISTER' })
      await expect(edit({ expectedRevision: 2, name: ' ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      // Repetir el alta choca con el código único: no nace otra caja.
      await expect(saveRegister('EDIT')).rejects.toMatchObject({ code: 'REGISTER_CODE_TAKEN', message: expect.stringContaining('Barra') })
      const other = await saveRegister('EDIT-2')

      await expect(saveRegister('EDIT', { id: other.id, expectedRevision: 1 })).rejects.toMatchObject({ code: 'REGISTER_CODE_TAKEN' })
      expect(await saveRegister('EDIT-2', { id: other.id, expectedRevision: 1, name: 'Mismo código' })).toMatchObject({ revision: 2 })
      expect((await ops().registers()).filter((row: { code: string }) => row.code === 'EDIT')).toMatchObject([{ name: 'Barra', revision: 2 }])
      expect(await edit({ expectedRevision: 2, name: 'EDIT' })).toMatchObject({ name: 'EDIT', revision: 3 })
      expect(await edit({ expectedRevision: 3, active: false })).toMatchObject({ active: false })
      await expect(ops().open(openArgs(register.id))).rejects.toMatchObject({ code: 'REGISTER_INACTIVE' })
    })

    it('abrir: bajo el mínimo o sin conciliar la base anterior se rechaza; repetir devuelve el mismo turno', async () => {
      const register = await saveRegister('OPEN', { minimumFloat: '50000.00' })
      const sessions = await count('cash_sessions')

      await expect(ops().open(openArgs(register.id, { details: [{ denominationMinor: '1000000', quantity: 1 }] }))).rejects.toMatchObject({ code: 'BELOW_MINIMUM' })
      expect(await count('cash_sessions')).toBe(sessions)
      const args = openArgs(register.id)
      const opened = await ops().open(args)

      expect(await ops().open(args)).toMatchObject({ id: opened.id })
      await expect(ops().open({ ...args, details: fifty(2) })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
      expect(await count('cash_sessions')).toBe(sessions + 1)
      await ops().begin(opened.id, opened.version)
      await ops().count({ sessionId: opened.id, phase: 'CLOSING', version: opened.version + 1, details: fifty(), idempotencyKey: key() })
      await ops().finalize({ sessionId: opened.id, version: opened.version + 2, retained: '50000.00', confirmedTransfer: false, idempotencyKey: key() })
      await expect(ops().open(openArgs(register.id))).rejects.toMatchObject({ code: 'PREVIOUS_FLOAT_REQUIRED' })
      await expect(ops().open(openArgs(register.id, { details: fifty(2), source: 'PREVIOUS_SESSION', reference: null, previousSessionId: opened.id }))).rejects.toMatchObject({ code: 'OPENING_VARIANCE' })
    })

    it('abrir con base 0 no exige referencia ni genera asiento; con dinero sí, y no permite saltarse la base anterior', async () => {
      const register = await saveRegister('ZERO')
      const none = { details: fifty(0), reference: null }

      await expect(ops().open(openArgs(register.id, { reference: null }))).rejects.toMatchObject({ code: 'SOURCE_REQUIRED' })
      await expect(ops().open(openArgs(register.id, { reference: '   ' }))).rejects.toThrow()
      const before = await accounts()
      const args = openArgs(register.id, none)
      const opened = await ops().open(args)

      expect(opened).toMatchObject({ status: 'OPEN', openingMinor: '0', expectedBalanceMinor: '0' })
      expect(await ops().open(args)).toMatchObject({ id: opened.id })
      expect(change(before, await accounts())).toEqual({})
      await move(opened.id, 'MANUAL_IN', '50000.00')
      const { version } = await box(opened.id)

      await ops().begin(opened.id, version)
      await ops().count({ sessionId: opened.id, phase: 'CLOSING', version: version + 1, details: fifty(), idempotencyKey: key() })
      await ops().finalize({ sessionId: opened.id, version: version + 2, retained: '50000.00', confirmedTransfer: false, idempotencyKey: key() })
      // Quedaron 50.000 en el cajón: declarar base 0 sin conciliarlos ocultaría un faltante.
      await expect(ops().open(openArgs(register.id, none))).rejects.toMatchObject({ code: 'PREVIOUS_FLOAT_REQUIRED' })
    })

    it('cierre con reconteo: el error de conteo se corrige antes de aprobar y cada paso resiste repetición y versión vieja', async () => {
      const id = await openBox('CLOSE')
      const version = async () => (await box(id)).version as number
      const begun = await version()

      await expect(ops().begin(id, begun + 5)).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
      const started = await ops().begin(id, begun)

      expect(started).toMatchObject({ status: 'CLOSING', version: begun + 1 })
      expect(await ops().begin(id, begun)).toMatchObject({ status: 'CLOSING', version: begun + 1 })
      // Empezado el cierre ya no se mueve dinero ni se vuelve a abrir.
      await expect(move(id, 'MANUAL_IN', '1000.00')).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN' })

      const countIt = (extra: Record<string, unknown> = {}) => ({ sessionId: id, phase: 'CLOSING', version: begun + 1, details: exact(4_000_000), idempotencyKey: key(), ...extra })
      const counts = await count('cash_counts')

      await expect(ops().count(countIt({ version: begun }))).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
      await expect(ops().count(countIt({ details: [...fifty(), ...fifty()] }))).rejects.toMatchObject({ code: 'INVALID_COUNT' })
      await expect(ops().count(countIt({ details: fifty(0) }))).rejects.toMatchObject({ code: 'ZERO_COUNT_CONFIRMATION' })
      await expect(ops().recount({ sessionId: id, version: begun + 1, details: fifty(), reason: 'Antes de contar', idempotencyKey: key() })).rejects.toMatchObject({ code: 'INVALID_STATE' })
      expect(await count('cash_counts')).toBe(counts)
      const wrong = countIt()
      const counted = await ops().count(wrong)

      expect(await ops().count(wrong)).toMatchObject({ id: counted.id })
      expect(await box(id)).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-1000000', closingCountId: counted.id })

      const again = (extra: Record<string, unknown> = {}) => ({ sessionId: id, version: begun + 2, details: fifty(), reason: 'Faltó un billete', idempotencyKey: key(), ...extra })

      await expect(ops().recount(again({ version: begun }))).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
      await expect(ops().recount(again({ reason: ' ' }))).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await expect(ops(supervisor).recount(again())).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
      const request = again()
      const recounted = await ops().recount(request)

      expect(await ops().recount(request)).toMatchObject({ id: recounted.id })
      expect(await box(id)).toMatchObject({ status: 'CLOSING', varianceMinor: '0', countAtCloseMinor: '5000000', closingCountId: recounted.id, version: begun + 3 })
      // El primer conteo queda en el historial.
      expect(await count('cash_counts')).toBe(counts + 2)

      const close = (extra: Record<string, unknown> = {}) => ({ sessionId: id, version: begun + 3, retained: '20000.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: key(), ...extra })

      await expect(ops().finalize(close({ version: begun }))).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
      await expect(ops().finalize(close({ retained: '60000.00' }))).rejects.toThrow()
      await expect(ops().finalize(close({ confirmedTransfer: false }))).rejects.toThrow()
      const entries = await count('journal_entries')

      expect(await box(id)).toMatchObject({ status: 'CLOSING' })
      const last = close()

      expect(await ops().finalize(last)).toMatchObject({ status: 'CLOSED', transferredMinor: '3000000', retainedMinor: '2000000' })
      const after = [await count('journal_entries'), await count('cash_movements')]

      expect(after[0]).toBeGreaterThanOrEqual(entries)
      expect(await ops().finalize(last)).toMatchObject({ id, status: 'CLOSED' })
      expect([await count('journal_entries'), await count('cash_movements')]).toEqual(after)
      // Cerrado es definitivo: no se recuenta ni se vuelve a empezar.
      await expect(ops().recount(again({ version: await version() }))).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(ops().begin(id, await version())).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN' })
    })

    it('aprobar una diferencia: versión vieja y estado incorrecto se rechazan, repetir no cambia nada y después no se recuenta', async () => {
      const id = await openBox('APPROVE')
      const { version } = await box(id)
      const approve = (at: number, reason = 'Faltante revisado') => ops(supervisor).approve({ sessionId: id, version: at, reason })

      await expect(approve(version)).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await ops().begin(id, version)
      await ops().count({ sessionId: id, phase: 'CLOSING', version: version + 1, details: exact(4_000_000), idempotencyKey: key() })
      await expect(approve(version)).rejects.toMatchObject({ code: 'SESSION_CHANGED' })
      await expect(approve(version + 2, ' ')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
      await approve(version + 2)
      const approved = await box(id)

      expect(approved).toMatchObject({ approvedBy: supervisor.id, varianceMinor: '-1000000' })
      await approve(version + 2)
      expect(await box(id)).toEqual(approved)
      await expect(ops().recount({ sessionId: id, version: approved.version, details: fifty(), reason: 'Tarde', idempotencyKey: key() })).rejects.toMatchObject({ code: 'INVALID_STATE' })
    })
  })
})
