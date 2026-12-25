/** @jest-environment node */
import { FiscalEngine } from '../application/fiscal-engine'
import { fiscalRepresentation } from '../application/representation'
import { refundDocument, saleDocument } from '../domain/build-document'
import {
 type FiscalSettings, saleEligibility, uvtMinor
} from '../domain/eligibility'
import { finalConsumer } from '../domain/fiscal-document'
import { openRange, startingNumber } from '../domain/numbering'
import type { FiscalIntent, StoredDocument } from '../domain/ports'
import {
 CUSTOMER, ISSUANCE, ISSUER, sale
} from './support'

const settings: FiscalSettings = {
  enabled: true, environment: 'PRODUCTION', activatedAtMs: 0, defaultDocument: 'POS', issuer: ISSUER, courtesyPolicy: 'UNSET',
  softwareId: 's', softwareName: 'pos', manufacturerId: '900373076', manufacturerName: 'F', testSetId: null
}
const item = { price: '11900', quantity: 2, code: 'IVA_19', rate: 19, scheme: '01', included: true }
const facts = () => sale([item])
const original = saleDocument(facts(), { type: 'POS', issuer: ISSUER, counterparty: finalConsumer(), dueDate: '2026-12-01' })
const stored = (change: Partial<StoredDocument> = {}): StoredDocument => ({
  duplicate: null, trackId: null, id: 'doc', docType: 'POS', environment: 'PRODUCTION', fullNumber: 'E1', code: 'a'.repeat(96), status: 'ACCEPTED', contingency: false, contingencySent: false, snapshot: original, issuance: ISSUANCE,
  xml: '<x/>', messages: [], attempts: 1, serviceFailures: 0, reference: 'R', ...change
} as StoredDocument)

/** Doble de persistencia: registra qué se intentó escribir. */
function engine (options: { allowed?: boolean, sale?: ReturnType<typeof facts>, previous?: StoredDocument[], fence?: { last: () => bigint | null, advance: () => void }, claimed?: Partial<StoredDocument>, from?: string, reply?: Record<string, unknown>, original?: Partial<StoredDocument>, next?: bigint[] } = {}) {
  const moves: Array<{ status: string, reasons?: Array<{ code: string }>, nextAttemptAtMs?: number }> = []
  const taken: string[] = []
  const network: string[] = []
  const finished: Array<Record<string, unknown>> = []
  const repository = {
    settings: async () => settings, transaction: async (work: (tx: null) => Promise<unknown>) => work(null),
    moveIntent: async (_id: string, _from: string, change: { status: string }) => { moves.push(change)

 return true },
    intent: async () => ({ id: 'parent', status: 'ISSUED' }), document: async () => stored(options.original), adjustments: async () => options.previous ?? [],
    usableRange: async () => ({ id: 'r', active: true, prefix: 'E', fromNumber: 1n, toNumber: 9n, nextNumber: options.next?.shift() ?? 1n, validFrom: '2020-01-01', validTo: '2099-01-01' }),
    takeNumber: async () => { taken.push('number')

 return 1n }, nextCounter: async () => 1, revisions: async () => 0, insertDocument: async () => undefined,
    claim: async () => ({ document: stored({ status: 'SENDING', ...options.claimed }), from: options.from ?? 'READY' }), finish: async (_id: string, _lease: number, change: Record<string, unknown>) => { finished.push(change)

 return true }
  }
  const line = original.lines[0]
  const instance = new FiscalEngine({
    repository: repository as never, fence: options.fence ?? { last: () => 0n, advance: () => undefined }, productionAllowed: () => options.allowed ?? true,
    source: {
      sale: async () => options.sale ?? facts(), vatResponsible: async () => true, customer: async () => null,
      refund: async () => ({ refundId: 'rf', saleId: 's', reference: 'R', completed: true, taxed: true, full: false, reason: '', amountMinor: '1190000', items: [{ lineId: line.sourceLineId, quantity: 1, amountMinor: '1190000', taxBaseMinor: '1000000', taxAmountMinor: '190000' }] })
    } as never,
    sealer: async () => ({ assertUsable: () => undefined, technicalKey: async () => 'k', seal: () => ({ code: 'c', xml: '<x/>' }), reseal: () => '<x/>', gateway: () => {
        network.push('gateway')
        const answer = (name: string) => async () => { network.push(name)

 return { outcome: { kind: 'ACCEPTED' }, statusCode: '00', messages: [], applicationResponse: null, trackId: null, ...options.reply } }

        return { send: answer('send'), status: answer('status'), statusZip: answer('statusZip') } as never
      } })
  })
  const intent = (sourceKind: 'SALE' | 'REFUND'): FiscalIntent => ({ id: 'i', environment: 'PRODUCTION', sourceKind, sourceId: 's', reference: 'R', status: 'PENDING', attempts: 0 } as unknown as FiscalIntent)

  return { instance, intent, moves, taken, network, finished }
}

describe('salvaguardas del motor', () => {
  it.each([[true, 'UNCERTAIN', true], [true, 'READY', false], [false, 'UNCERTAIN', false]])('aceptado con la 04 enviada=%s tras %s: versión sin confirmar=%s', async (contingencySent, from, versionUnconfirmed) => {
    const test = engine({ claimed: { docType: 'INVOICE', contingency: true, contingencySent }, from })

    await test.instance.transmit('doc')
    expect(test.finished).toEqual([expect.objectContaining({ status: 'ACCEPTED', versionUnconfirmed })])
  })

  it('un descuadre con lo cobrado bloquea sin gastar consecutivo', async () => {
    const test = engine({ sale: { ...facts(), netTotal: '23801.00' } })

    expect(await test.instance.issue(test.intent('SALE'))).toBeNull()
    expect(test.moves).toEqual([expect.objectContaining({ status: 'BLOCKED', reasons: expect.arrayContaining([expect.objectContaining({ code: 'SOURCE_TOTAL' })]) })])
    expect(test.taken).toEqual([])
  })

  it('una nota que supera lo facturado, sumadas las anteriores, no toma consecutivo', async () => {
    const note = (quantity: number) => stored({ snapshot: refundDocument(original, { refundId: 'x', reference: 'R', reason: '', full: false, amountMinor: String(1_190_000 * quantity), items: [{ lineId: original.lines[0].sourceLineId, quantity, amountMinor: String(1_190_000 * quantity), taxBaseMinor: String(1_000_000 * quantity), taxAmountMinor: String(190_000 * quantity) }] }, { documentId: 'doc', number: 'E1', code: 'c', issueDate: '2026-12-01', typeCode: '20' }, '2026-12-01') })
    const allowed = engine({ previous: [note(1)] })
    const exceeded = engine({ previous: [note(2)] })

    await allowed.instance.issue(allowed.intent('REFUND'))
    await exceeded.instance.issue(exceeded.intent('REFUND'))
    expect(allowed.taken).toHaveLength(1)
    expect(exceeded.taken).toEqual([])
    expect(exceeded.moves.at(-1)).toMatchObject({ status: 'BLOCKED' })
  })

  it('sin autorización del equipo, producción no numera ni sale a la red', async () => {
    const test = engine({ allowed: false })

    await test.instance.issue(test.intent('SALE'))
    expect(test.moves).toEqual([expect.objectContaining({ status: 'BLOCKED', reasons: [expect.objectContaining({ code: 'PRODUCTION_LOCKED' })] })])
    await test.instance.transmit('doc')
    expect(test.taken).toEqual([])
    expect(test.network).toEqual([])
    expect(test.finished).toEqual([expect.objectContaining({ status: 'READY' })])
  })
})

describe('consecutivos y respuestas anómalas', () => {
  it('sin poder guardar la marca no se expide: espera con motivo visible', async () => {
    for (const fence of [{ last: () => 0n, advance: () => { throw new Error('ENOSPC') } }, { last: () => { throw new Error('EACCES') }, advance: () => undefined }]) {
      const test = engine({ fence })

      await test.instance.issue(test.intent('SALE'))
      expect(test.taken).toEqual([])
      expect(test.moves).toEqual([expect.objectContaining({ status: 'PENDING', reasons: [expect.objectContaining({ code: 'NUMBERING_FENCE' })] })])
    }
  })

  it('marca adelantada: conflicto si otro proceso acaba de numerar, restauración si el rango sigue igual', async () => {
    const fence = { last: () => 1n, advance: () => undefined }
    const race = engine({ fence, next: [1n, 2n] })
    const restored = engine({ fence, next: [1n, 1n] })

    await race.instance.issue(race.intent('SALE'))
    await restored.instance.issue(restored.intent('SALE'))
    expect(race.moves).toEqual([expect.objectContaining({ status: 'PENDING' })])
    expect(restored.moves).toEqual([expect.objectContaining({ status: 'BLOCKED', reasons: [expect.objectContaining({ code: 'NUMBERING_BEHIND' })] })])
  })

  it('la nota espera al original pocos minutos aunque lleve muchos intentos', async () => {
    const test = engine({ original: { status: 'UNCERTAIN' } })

    await test.instance.issue({ ...test.intent('REFUND'), attempts: 40 })
    expect(test.moves[0]).toMatchObject({ status: 'PENDING', reasons: [{ code: 'ORIGINAL_NOT_ACCEPTED' }] })
    expect(test.moves[0].nextAttemptAtMs! - Date.now()).toBeLessThanOrEqual(5 * 60_000)
  })

  it('una aceptación de otro documento no valida este', async () => {
    const test = engine({ reply: { trackId: 'b'.repeat(96) } })

    await test.instance.transmit('doc')
    expect(test.finished).toEqual([expect.objectContaining({ status: 'UNCERTAIN' })])
    const own = engine({ reply: { trackId: 'A'.repeat(96) } })

    await own.instance.transmit('doc')
    expect(own.finished).toEqual([expect.objectContaining({ status: 'ACCEPTED' })])
  })

  it('número repetido en el set de pruebas: la siguiente consulta usa el código, no el envío', async () => {
    const test = engine({ from: 'UNCERTAIN', claimed: { trackId: 'zip-1' }, reply: { outcome: { kind: 'SERVICE_FAILURE' }, statusCode: 'DUPLICATE' } })

    await test.instance.transmit('doc')
    expect(test.network).toContain('statusZip')
    expect(test.finished).toEqual([expect.objectContaining({ status: 'UNCERTAIN', trackId: null, duplicate: 'SEEN' })])
  })

  it('rango: el vigente manda aunque haya otro activo vencido antes', () => {
    const range = { id: 'viejo', docType: 'INVOICE', environment: 'PRODUCTION', active: true, prefix: 'F', resolution: '1', fromNumber: 1n, toNumber: 9n, nextNumber: 1n, validFrom: '2020-01-01', validTo: '2020-12-31' } as const

    expect(openRange([range, { ...range, id: 'nuevo', validTo: '2099-12-31' }], 'INVOICE', 'PRODUCTION', '2026-06-01')?.id).toBe('nuevo')
    expect(openRange([range], 'INVOICE', 'PRODUCTION', '2026-06-01')).toBeNull()
    expect([startingNumber(1n, 0n, []), startingNumber(1n, 7n, [3n]), startingNumber(1n, 2n, [9n]), startingNumber(100n, 7n, [])]).toEqual([1n, 8n, 10n, 100n])
  })
})

describe('elegibilidad', () => {
  const decide = (change: Partial<ReturnType<typeof facts>> = {}, customer: typeof CUSTOMER | null = null, config: Partial<FiscalSettings> = {}) => saleEligibility({ ...facts(), ...change }, { ...settings, ...config }, customer, true)
  const codes = (result: ReturnType<typeof decide>) => result.reasons.map(reason => reason.code)

  it('cortesía sin política, cliente sin correo, sin desglose o en cero: bloqueadas con su motivo', () => {
    const courtesy = sale([{ ...item, free: true }, item])

    expect(codes(saleEligibility(courtesy, settings, null, true))).toEqual(['COURTESY_POLICY'])
    expect(saleEligibility(courtesy, { ...settings, courtesyPolicy: 'REFERENCE_PRICE_WITHOUT_TAX' }, null, true).decision).toBe('ISSUE')
    expect(codes(decide({}, { ...CUSTOMER, email: null }))).toEqual(['CUSTOMER_EMAIL'])
    expect(codes(decide({ taxEngineVersion: null }))).toEqual(['NO_TAX_BREAKDOWN'])
    expect(codes(decide({ netTotal: '0' }))).toContain('ZERO_TOTAL')
    expect(codes(decide({}, null, { issuer: null }))).toEqual(['ISSUER_INCOMPLETE'])
  })

  it('tope de 5 UVT: exacto sigue en POS, un peso más pasa a factura; un año sin dato no lo amplía', () => {
    const limit = Number(5n * uvtMinor(2026)) / 100
    const at = (base: number) => decide({ createdAtMs: Date.UTC(2026, 5, 1), netTotal: String(base), lines: facts().lines.map(line => ({ ...line, taxAmount: '0' })) })

    expect(at(limit)).toMatchObject({ type: 'POS' })
    expect(at(limit + 1)).toMatchObject({ type: 'INVOICE', reasons: [{ code: 'OVER_POS_LIMIT' }] })
    expect(uvtMinor(2035)).toBe(uvtMinor(2026))
  })
})

it('la representación solo dice «validado» con la aceptación de la DIAN', () => {
  const notice = (change: Partial<StoredDocument>) => fiscalRepresentation(stored(change)).notice

  expect(notice({})).toBe('Documento validado por la DIAN')
  for (const change of [{ status: 'READY' }, { status: 'UNCERTAIN' }, { status: 'UNCERTAIN', contingency: true }, { status: 'REJECTED' }, { environment: 'TEST' }] as Array<Partial<StoredDocument>>) expect(notice(change)).not.toMatch(/^Documento validado/)
})
