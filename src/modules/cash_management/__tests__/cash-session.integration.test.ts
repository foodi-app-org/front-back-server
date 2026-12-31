/** @jest-environment node */
import { createTenantSandbox } from './support/tenant-sandbox'

/**
 * Integración del ciclo de una sesión de caja contra las migraciones REALES
 * de un tenant, sobre un archivo SQLite temporal (el mismo motor que usa la
 * app de escritorio). No toca ninguna base real.
 */
const STORE = 'store-cash-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }
/** SUPERADMIN (dueño): exento de las reglas de segunda persona. */
const owner = { id: 'owner-1', storeId: STORE, rbac: { isOwner: true, permissions: {} } }
const sandbox = createTenantSandbox(STORE, cashier)

jest.setTimeout(120_000)

// Loaded lazily so the connection singleton points at the sandbox.
const factory = () => require('../main/factories/cash-services.factory')

describe('Sesión de caja — integración SQLite', () => {
  beforeAll(() => sandbox.setup())
  afterAll(() => sandbox.teardown())

  // $50.000 and $10.000 / $5.000 notes, expressed in minor units (centavos).
  const bills = (fifty: number, ten = 0, five = 0) => [
    { denominationMinor: '5000000', quantity: fifty },
    { denominationMinor: '1000000', quantity: ten },
    { denominationMinor: '500000', quantity: five }
  ].filter(d => d.quantity > 0)
  const cash = () => factory().CashServicesTenantFactory(cashier)
  let registerId: string
  let cashMethodId: string
  let firstSessionId: string

  beforeAll(async () => {
    const services = cash()
    const register = await services.operations.saveRegister({
      code: 'CAJA-1', name: 'Caja principal', defaultFloat: '100000.00', minimumFloat: '50000.00',
      closingTolerance: '0.00', blindCountRequired: false, active: true
    })

    registerId = register.id
    const methods = await services.financialMethodReader.findAll(STORE)
    const cashMethod = methods.find((x: { financialKind: string }) => x.financialKind === 'CASH')

    expect(cashMethod).toBeDefined()
    cashMethodId = cashMethod.payId
  })

  const session = (id: string) => cash().operations.getSession(id)

  it('cierra cuadrado: apertura, entrada, gasto, arqueo exacto y traslado', async () => {
    const { operations } = cash()
    const opened = await operations.open({
      registerId, details: bills(2), source: 'TREASURY', reference: 'Fondo de tesorería',
      idempotencyKey: 'open-1', selectedPaymentMethodIds: [cashMethodId]
    })

    firstSessionId = opened.id
    expect(opened).toMatchObject({ status: 'OPEN', openingMinor: '10000000' })

    const entry = await operations.move({ sessionId: opened.id, type: 'MANUAL_IN', amount: '20000.00', reason: 'Base adicional', idempotencyKey: 'in-1' })

    await operations.move({ sessionId: opened.id, type: 'EXPENSE', amount: '5000.00', reason: 'Bolsas', reference: 'Factura 123', idempotencyKey: 'exp-1' })

    let s = await session(opened.id)

    expect(s.expectedBalanceMinor).toBe('11500000')
    expect(s.movementSequence).toBe(2)

    // Replaying the same key returns the original movement and does not post twice.
    const replay = await operations.move({ sessionId: opened.id, type: 'MANUAL_IN', amount: '20000.00', reason: 'Base adicional', idempotencyKey: 'in-1' })

    expect(replay.id).toBe(entry.id)
    expect((await session(opened.id)).expectedBalanceMinor).toBe('11500000')

    await operations.begin(opened.id, s.version)
    s = await session(opened.id)
    await operations.count({ sessionId: opened.id, phase: 'CLOSING', version: s.version, details: bills(2, 1, 1), idempotencyKey: 'count-1' })
    s = await session(opened.id)
    expect(s).toMatchObject({ status: 'CLOSING', varianceMinor: '0' })

    const closed = await operations.finalize({
      sessionId: opened.id, version: s.version, retained: '100000.00', destination: 'Caja fuerte',
      confirmedTransfer: true, idempotencyKey: 'close-1'
    })

    expect(closed).toMatchObject({ status: 'CLOSED', retainedMinor: '10000000', transferredMinor: '1500000', expectedBalanceMinor: '10000000' })
  })

  it('publica cambios confirmados de catálogo y turno para otros puestos', async () => {
    const { eventBus } = require('@shared/infrastructure/event-bus')
    const { PubSub } = require('graphql-subscriptions')
    const { cashSignals } = require('../infrastructure/realtime/cash-stream')
    const { cashManagementChangedSubscriber } = require('../infrastructure/subscribers/cash-management-changed.subscriber')
    const pubsub = new PubSub()
    const unsubscribe = eventBus.subscribe(cashManagementChangedSubscriber(pubsub))
    const viewer = await cashSignals(pubsub, STORE)
    const { operations } = cash()
    const expectChange = async (topic: string) => {
      let timeout: ReturnType<typeof setTimeout> | undefined

      try {
        const result = await Promise.race([
          viewer.next(),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`Evento ausente: ${topic}`)), 2000) })
        ])

        expect(result).toMatchObject({
          value: { storeId: STORE, kind: 'CHANGE', topics: expect.arrayContaining([topic]) }
        })
      } finally {
        clearTimeout(timeout)
      }
    }

    try {
      expect(await viewer.next()).toMatchObject({ value: { kind: 'READY' } })
      const register = await operations.saveRegister({
        code: 'CAJA-WS', name: 'Caja de sincronización', defaultFloat: '100000.00', minimumFloat: '50000.00',
        closingTolerance: '0.00', blindCountRequired: false, active: true
      })

      await expectChange('CATALOG')

      const opened = await operations.open({
        registerId: register.id, details: bills(2), source: 'TREASURY', reference: 'Tesorería',
        idempotencyKey: 'open-ws', selectedPaymentMethodIds: [cashMethodId]
      })

      await expectChange('SESSION')
      await operations.begin(opened.id, opened.version)
      await expectChange('SESSION')
      const closing = await operations.getSession(opened.id)

      await operations.count({ sessionId: opened.id, phase: 'CLOSING', version: closing.version, details: bills(2), idempotencyKey: 'count-ws' })
      const counted = await operations.getSession(opened.id)

      await expectChange('SESSION')
      await operations.finalize({
        sessionId: opened.id, version: counted.version, retained: '100000.00',
        confirmedTransfer: false, idempotencyKey: 'close-ws'
      })
      await expectChange('SESSION')
      expect(await operations.registers()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: register.id, availability: 'AVAILABLE' })
      ]))
    } finally {
      await viewer.return()
      unsubscribe()
    }
  })

  it('rechaza reutilizar una clave de idempotencia con otro importe', async () => {
    const { operations } = cash()

    await expect(operations.move({ sessionId: firstSessionId, type: 'MANUAL_IN', amount: '99999.00', reason: 'Base adicional', idempotencyKey: 'in-1' }))
      .rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' })
  })

  it('no admite movimientos en una sesión cerrada', async () => {
    await expect(cash().operations.move({ sessionId: firstSessionId, type: 'MANUAL_IN', amount: '1000.00', reason: 'Tarde', idempotencyKey: 'late-1' }))
      .rejects.toThrow()
    expect((await session(firstSessionId)).expectedBalanceMinor).toBe('10000000')
  })

  it('un faltante exige aprobación de un supervisor distinto al cajero', async () => {
    const { operations } = cash()
    const opened = await operations.open({
      registerId, details: bills(2), source: 'PREVIOUS_SESSION', previousSessionId: firstSessionId,
      idempotencyKey: 'open-2', selectedPaymentMethodIds: [cashMethodId]
    })
    let s = await session(opened.id)

    await operations.begin(opened.id, s.version)
    s = await session(opened.id)
    // $95.000 counted against $100.000 expected.
    await operations.count({ sessionId: opened.id, phase: 'CLOSING', version: s.version, details: bills(1, 4, 1), idempotencyKey: 'count-2' })
    s = await session(opened.id)
    expect(s).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-500000' })

    await expect(operations.approve({ sessionId: opened.id, version: s.version, reason: 'Me apruebo' }))
      .rejects.toMatchObject({ code: 'APPROVAL_REQUIRED' })
    await expect(operations.finalize({ sessionId: opened.id, version: s.version, retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: 'close-2' }))
      .rejects.toThrow()

    await factory().CashServicesTenantFactory(supervisor).operations.approve({ sessionId: opened.id, version: s.version, reason: 'Faltante de $5.000 revisado' })
    s = await session(opened.id)
    const closed = await operations.finalize({
      sessionId: opened.id, version: s.version, retained: '0.00', destination: 'Caja fuerte',
      confirmedTransfer: true, idempotencyKey: 'close-2'
    })

    expect(closed).toMatchObject({ status: 'CLOSED', approvedBy: supervisor.id, transferredMinor: '9500000' })
  })

  it('superadmin (dueño) aprueba la diferencia de su propio arqueo sin otro supervisor', async () => {
    const ops = factory().CashServicesTenantFactory(owner).operations
    const register = await ops.saveRegister({ defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00',
      blindCountRequired: false, active: true, code: 'CAJA-OWNER', name: 'Caja del dueño' })
    const opened = await ops.open({ registerId: register.id, details: bills(2), source: 'TREASURY', reference: 'Fondo',
      idempotencyKey: 'open-owner', selectedPaymentMethodIds: [cashMethodId] })
    let s = await session(opened.id)

    await ops.begin(opened.id, s.version)
    s = await session(opened.id)
    await ops.count({ sessionId: opened.id, phase: 'CLOSING', version: s.version, details: bills(1, 4, 1), idempotencyKey: 'count-owner' })
    s = await session(opened.id)
    expect(s).toMatchObject({ status: 'PENDING_APPROVAL', varianceMinor: '-500000' })
    await ops.approve({ sessionId: opened.id, version: s.version, reason: 'Faltante revisado por el dueño' })
    s = await session(opened.id)
    const closed = await ops.finalize({ sessionId: opened.id, version: s.version, retained: '0.00', destination: 'Caja fuerte', confirmedTransfer: true, idempotencyKey: 'close-owner' })

    expect(closed).toMatchObject({ status: 'CLOSED', approvedBy: owner.id })
  })

  it('dos operadores abren turnos simultáneos en cajas físicas distintas, sin compartir custodia', async () => {
    const a = cash().operations
    const b = factory().CashServicesTenantFactory(supervisor).operations
    const registerInput = { defaultFloat: '100000.00', minimumFloat: '50000.00', closingTolerance: '0.00',
      blindCountRequired: false, active: true }
    const second = await b.saveRegister({ ...registerInput, code: 'CAJA-2', name: 'Caja segunda' })
    const third = await b.saveRegister({ ...registerInput, code: 'CAJA-3', name: 'Caja tercera' })
    const opening = { details: bills(2), source: 'TREASURY' as const,
      reference: 'Fondo independiente', selectedPaymentMethodIds: [cashMethodId] }
    const cashierShift = await a.open({ ...opening, registerId: second.id, idempotencyKey: 'open-parallel-a' })

    await expect(b.open({ ...opening, registerId: second.id, idempotencyKey: 'open-same-drawer' }))
      .rejects.toMatchObject({ code: 'REGISTER_IN_USE' })
    await expect(b.begin(cashierShift.id, cashierShift.version)).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
    expect(await b.registers()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: second.id, availability: 'OCCUPIED' }),
      expect.objectContaining({ id: third.id, availability: 'AVAILABLE' })
    ]))

    const supervisorShift = await b.open({ ...opening, registerId: third.id, idempotencyKey: 'open-parallel-b' })

    expect(cashierShift).toMatchObject({ status: 'OPEN', openedBy: cashier.id })
    expect(supervisorShift).toMatchObject({ status: 'OPEN', openedBy: supervisor.id })
    expect(await b.registers()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: third.id, availability: 'OWN_SHIFT' })
    ]))
    await a.begin(cashierShift.id, cashierShift.version)
    await expect(b.begin(cashierShift.id, cashierShift.version)).rejects.toMatchObject({ code: 'SESSION_OPERATOR_MISMATCH' })
  })

})
