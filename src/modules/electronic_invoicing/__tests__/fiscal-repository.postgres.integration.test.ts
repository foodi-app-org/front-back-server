/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import type { FiscalRange } from '../domain/ports'

/**
 * Migración, numeración y arrendamiento sobre el motor elegido (`TEST_DB=postgres` para bloqueos de fila reales).
 * Solo aplica la DDL fiscal: en PostgreSQL la secuencia completa del comercio falla antes de llegar a ella por
 * migraciones previas ajenas a este módulo (nombres de índice de más de 63 caracteres).
 */
const STORE = '5a1e0000-0000-4000-8000-00000000f15d'
const sandbox = createTenantSandbox(STORE, { id: '5a1e0000-0000-4000-8000-0000000000c2' })

jest.setTimeout(120_000)

describe('persistencia fiscal', () => {
  const ddl = () => require('../infrastructure/db/sequelize/migrations/ddl/20261225100000-electronic-invoicing') as typeof import('../infrastructure/db/sequelize/migrations/ddl/20261225100000-electronic-invoicing')
  const repository = () => new (require('../infrastructure/repositories/fiscal.repository') as typeof import('../infrastructure/repositories/fiscal.repository')).FiscalRepository(STORE)
  const range: FiscalRange = { id: 'range-1', docType: 'POS', environment: 'TEST', resolution: '18760000001', prefix: 'EPOS', fromNumber: 1n, toNumber: 1000n, nextNumber: 1n, validFrom: '2020-01-01', validTo: '2099-12-31', active: true }
  const row = (index: number, number: bigint) => ({
    id: `doc-${index}`, intentId: `intent-${index}`, revision: 1, sourceKind: 'SALE', sourceId: `sale-${index}`, saleId: `sale-${index}`, reference: `R-${index}`, docType: 'POS', environment: 'TEST', rangeId: range.id,
    fullNumber: `EPOS${number}`, code: `code-${index}`, status: 'READY', contingency: false, contingencySent: false, snapshot: '{}', snapshotHash: 'h', issuance: '{}', fileName: 'f', xml: '<x/>', xmlHash: 'h',
    attempts: 0, serviceFailures: 0, nextAttemptAtMs: 0, payableMinor: '1', taxesMinor: '0', issuedAtMs: index, updatedAtMs: 0
  })

  beforeAll(async () => {
    await sandbox.setup(async db => {
      const qi = db.connect().getQueryInterface()

      await ddl().up(qi, db.tenant)
      await ddl().up(qi, db.tenant)
    })
    await repository().createRange(range, 'tester', 0)
    // Otro rango con el mismo siguiente número: tomar uno no puede mover el otro.
    await repository().createRange({ ...range, id: 'range-2', docType: 'INVOICE', prefix: 'SETP' }, 'tester', 0)
  })
  afterAll(() => sandbox.teardown())

  it('40 expediciones compitiendo: consecutivos contiguos, sin repetir y sin mover otro rango', async () => {
    const store = repository()
    const take = async (index: number): Promise<bigint> => {
      for (;;) {
        const current = (await store.ranges()).find(item => item.id === range.id)!

        try {
          return await store.transaction(async transaction => {
            const number = await store.takeNumber(current, 1, transaction)

            // Cada quinta transacción falla tras tomar el número: debe devolverlo.
            if (index % 5 === 0 && !failed.has(index)) { failed.add(index); throw new Error('caída') }
            await store.insertDocument(row(index, number), transaction)

            return number
          })
        } catch (error) { if (!['RANGE_CONFLICT'].includes((error as { code?: string }).code ?? '') && (error as Error).message !== 'caída') throw error }
      }
    }
    const failed = new Set<number>()
    const numbers = await Promise.all(Array.from({ length: 40 }, (_, index) => take(index)))

    expect(numbers.map(Number).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(failed.size).toBe(8)
    expect((await store.ranges()).map(item => [item.id, item.nextNumber]).sort()).toEqual([['range-1', 41n], ['range-2', 1n]])
  })

  it('los índices únicos rechazan número y código repetidos', async () => {
    const store = repository()

    await expect(store.transaction(transaction => store.insertDocument({ ...row(90, 1n), code: 'otro' }, transaction))).rejects.toThrow()
    await expect(store.transaction(transaction => store.insertDocument({ ...row(91, 999n), code: 'code-1' }, transaction))).rejects.toThrow()
  })

  it('ocho trabajadores y un documento: solo uno lo toma', async () => {
    const store = repository()
    const claims = await Promise.all(Array.from({ length: 8 }, () => store.claim('doc-3', 1000, 2000)))

    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(await store.document({ id: 'doc-4' })).toMatchObject({ status: 'READY', attempts: 0 })
  })

  it('arrendamiento perdido: quien llega tarde no escribe aunque el documento siga en envío', async () => {
    const store = repository()
    const attempt = { operation: 'SEND', outcome: 'X', statusCode: null, messages: [], xmlHash: 'h', startedAtMs: 0, endedAtMs: 0 }

    expect(await store.claim('doc-5', 1000, 2000)).not.toBeNull()
    expect(await store.claim('doc-5', 2001, 5000)).toMatchObject({ from: 'UNCERTAIN' })
    expect(await store.finish('doc-5', 2000, { status: 'REJECTED' }, attempt)).toBe(false)
    expect(await store.document({ id: 'doc-5' })).toMatchObject({ status: 'SENDING' })
    expect(await store.finish('doc-5', 5000, { status: 'ACCEPTED' }, attempt)).toBe(true)
  })

  it('la obligación se descarta con la transacción de la venta y no se duplica al repetirla', async () => {
    const { recordFiscalIntent } = require('../infrastructure/repositories/record-intent') as typeof import('../infrastructure/repositories/record-intent')
    const store = repository()
    const source = { kind: 'SALE' as const, id: 'sale-tx', reference: 'R-TX' }

    await store.saveSettings({ ...await store.settings(), enabled: true, activatedAtMs: 1 }, 'tester', 1)
    await expect(store.transaction(async transaction => { await recordFiscalIntent(STORE, transaction, source); throw new Error('la venta falló') })).rejects.toThrow('la venta falló')
    expect(await store.intent({ sourceId: 'sale-tx' })).toBeNull()
    for (let round = 0; round < 2; round++) await store.transaction(transaction => recordFiscalIntent(STORE, transaction, source))
    expect(await store.intents('PENDING', 100)).toHaveLength(1)
  })

  it('contador anual concurrente sin repetir', async () => {
    const store = repository()
    const values = await Promise.all(Array.from({ length: 20 }, () => store.transaction(transaction => store.nextCounter('file-TEST-26', transaction))))

    expect(values.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
  })

  it('ocho pasadas a la vez: una sola entrega automática y un solo uso del permiso', async () => {
    const store = repository()
    const open = (source: 'AUTO' | 'MANUAL') => store.openDelivery({ documentId: 'doc-x', source, recipient: 'a@test.local', status: 'SENDING' }, 'tester', 1)

    expect((await Promise.all(Array.from({ length: 8 }, () => open('AUTO')))).filter(Boolean)).toHaveLength(1)
    expect((await Promise.all([open('MANUAL'), open('MANUAL')])).filter(Boolean)).toHaveLength(2)
    await store.saveSecret('credential-grant', 'sellado', null, 'tester', 1)
    expect((await Promise.all(Array.from({ length: 8 }, () => store.takeSecret('credential-grant')))).filter(Boolean)).toEqual(['sellado'])
  })

  it('una entrega fallida sin envío la reabre un solo proceso, y ninguno si ya se envió a mano a ese correo', async () => {
    const store = repository()
    const open = (documentId: string, source: 'AUTO' | 'MANUAL', at: number) => store.openDelivery({ documentId, source, recipient: 'a@test.local', status: 'SENDING' }, 'tester', at)

    for (const id of ['doc-r1', 'doc-r2']) await store.closeDelivery((await open(id, 'AUTO', 10))!.id, 'FAILED', 'sin conexión', 11, 20)
    expect(await open('doc-r1', 'AUTO', 19)).toBeNull()
    expect((await Promise.all(Array.from({ length: 8 }, () => open('doc-r1', 'AUTO', 20)))).filter(Boolean)).toEqual([expect.objectContaining({ attempts: 2 })])
    await store.closeDelivery((await open('doc-r2', 'MANUAL', 15))!.id, 'SENT', null, 16)
    expect((await Promise.all(Array.from({ length: 8 }, () => open('doc-r2', 'AUTO', 20)))).filter(Boolean)).toEqual([])
    expect(await store.deliveryRetries(0, 1_000, 10)).toEqual([])
  })

  it('nota a mano contra expedición automática: gana una sola', async () => {
    const store = repository()

    await store.saveSettings({ ...await store.settings(), enabled: false, activatedAtMs: 1 }, 'tester', 1)
    for (let round = 0; round < 8; round++) {
      const id = `race-${round}`
      const model = (require('../infrastructure/db/sequelize/models/sequelize-fiscal.models') as typeof import('../infrastructure/db/sequelize/models/sequelize-fiscal.models')).FiscalIntentModel.schema(sandbox.db.tenant)

      await model.create({ id, environment: 'PRODUCTION', sourceKind: 'REFUND', sourceId: id, reference: id, status: 'PENDING', docType: null, reasons: null, attempts: 0, nextAttemptAtMs: 1, createdAtMs: 1, updatedAtMs: 1 })
      const claim = () => store.transaction(async transaction => { if (!await store.claimExternalNote(id, id, 2, transaction)) throw new Error('la expide el sistema') }).then(() => true, () => false)
      const issue = () => store.transaction(async transaction => {
        if (!await store.moveIntent(id, 'PENDING', { status: 'ISSUED' }, 2, transaction)) return false
        await store.insertDocument({ ...row(500 + round, BigInt(500 + round)), environment: 'PRODUCTION', sourceKind: 'REFUND', sourceId: id, intentId: id }, transaction)

        return true
      })
      // Se turnan: unas veces llega primero la persona y otras el motor.
      const first = round % 2 ? issue() : claim()
      const second = round % 2 ? claim() : issue()
      const [issued, claimed] = round % 2 ? [await first, await second] : [await second, await first]

      expect([issued, claimed].filter(Boolean)).toHaveLength(1)
      expect(await store.intent({ id })).toMatchObject({ status: claimed ? 'SKIPPED' : 'ISSUED' })
    }
  })

  it('la reversión se niega si hay documentos expedidos', async () => {
    await expect(ddl().down(sandbox.db.connect().getQueryInterface(), sandbox.db.tenant)).rejects.toThrow('documentos fiscales expedidos')
  })
})
