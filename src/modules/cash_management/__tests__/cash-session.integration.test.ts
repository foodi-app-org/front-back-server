/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Integración del ciclo de una sesión de caja contra las migraciones REALES
 * de un tenant, sobre un archivo SQLite temporal (el mismo motor que usa la
 * app de escritorio). No toca ninguna base real.
 */
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'foodi-cash-'))
process.env.DIALECT_DB = 'sqlite'
// The approval rule under test must not depend on the developer's .env.
process.env.VENTY_CASH_ALLOW_SELF_APPROVAL = 'false'
process.env.PATH_EXTERNAL_OS = path.relative(os.homedir(), sandbox)

jest.setTimeout(120_000)

const STORE = 'store-cash-it'
const cashier = { id: 'cashier-1', storeId: STORE }
const supervisor = { id: 'supervisor-1', storeId: STORE }

// Loaded after the env above so the connection singleton points at the sandbox.
const load = () => ({
  connect: require('@shared/infrastructure/db/sequelize/sequelize.connect').default,
  models: require('@shared/infrastructure/db/sequelize/orm/models'),
  umzug: require('@shared/infrastructure/db/sequelize/migrations/umzug.config'),
  factory: require('../main/factories/cash-services.factory'),
  tenant: require('@shared/utils/tenant.utils')
})

describe('Sesión de caja — integración SQLite', () => {
  let m: ReturnType<typeof load>

  beforeAll(async () => {
    m = load()
    // Same bootstrap order as src/server.ts: model tables, then public seeds,
    // then the tenant schema.
    await m.connect().sync()
    await m.umzug.runPublicMigrations()
    // Tenant seeds reference the owning store and user.
    const { User, Store } = m.models.models
    await User.schema('public').create({ id: cashier.id, email: 'cajero@test.local', name: 'Cajero' })
    await Store.schema('public').create({
      idStore: STORE, id: cashier.id, storeName: 'Tienda de prueba', deliveryTimeMinutes: 30,
      emailStore: 'tienda@test.local', storePhone: '3000000000'
    })
    const migrator = await m.umzug.createUmzugMigrator(m.tenant.getTenantName(STORE))
    await migrator.up()
  })

  afterAll(async () => {
    await m?.connect().close()
    fs.rmSync(sandbox, { recursive: true, force: true })
  })

  // $50.000 and $10.000 / $5.000 notes, expressed in minor units (centavos).
  const bills = (fifty: number, ten = 0, five = 0) => [
    { denominationMinor: '5000000', quantity: fifty },
    { denominationMinor: '1000000', quantity: ten },
    { denominationMinor: '500000', quantity: five }
  ].filter(d => d.quantity > 0)

  const cash = () => m.factory.CashServicesTenantFactory(cashier)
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

    await m.factory.CashServicesTenantFactory(supervisor).operations.approve({ sessionId: opened.id, version: s.version, reason: 'Faltante de $5.000 revisado' })
    s = await session(opened.id)
    const closed = await operations.finalize({
      sessionId: opened.id, version: s.version, retained: '0.00', destination: 'Caja fuerte',
      confirmedTransfer: true, idempotencyKey: 'close-2'
    })
    expect(closed).toMatchObject({ status: 'CLOSED', approvedBy: supervisor.id, transferredMinor: '9500000' })
  })
})
