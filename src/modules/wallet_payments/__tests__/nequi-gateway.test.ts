/** @jest-environment node */
import type { ProviderAccess } from '../domain/ports'
import {
 evidenceProblem, fromProviderAmount, nextPollDelay, outstanding, safeError, SLOW_AFTER_MS, SLOW_POLL_MS, toProviderAmount, WalletError, watchDelay
} from '../domain/wallet-payment'
import { NequiGateway } from '../infrastructure/nequi/nequi-gateway'
import { walletEnvironment } from '../main/wallet.factory'
import { NequiSimulator } from './nequi-simulator'

const access: ProviderAccess = { accountId: 'a1', environment: 'QA', merchantCode: 'NIT_1', credentials: { clientId: 'id', clientSecret: 'clave', apiKey: 'llave' } }
const open = (now = Date.now) => { const nequi = new NequiSimulator({ id: 'clave' })

 return { nequi, gateway: new NequiGateway(nequi.transport, now) } }

describe('contrato de Nequi', () => {
  it('envía la petición publicada al sandbox y lee cada estado', async () => {
    const { nequi, gateway } = open()
    const created = await gateway.generate(access, { reference: 'REF1', amountMinor: BigInt(4_580_000) })

    if (created.kind !== 'CREATED') throw new Error(created.code)
    expect(nequi.calls[0]).toMatchObject({ operation: 'generateCodeQR', host: 'api.sandbox.nequi.com', body: { code: 'NIT_1', value: '45800', reference1: 'REF1' }, headers: { Authorization: 'Bearer token-id', 'x-api-key': 'llave' } })
    expect(await gateway.status(access, created.qrValue)).toEqual({ kind: 'PENDING', code: '33' })
    nequi.pay(created.qrValue)
    expect(await gateway.status(access, created.qrValue)).toEqual({ kind: 'PAID', code: '35', amountMinor: BigInt(4_580_000), externalId: 'M2' })
    expect(await gateway.reverse(access, { qrValue: created.qrValue, amountMinor: BigInt(4_580_000), phone: '3001234567' })).toEqual({ kind: 'REVERSED', code: '0' })
    expect(nequi.calls.at(-1)?.body).toEqual({ qrValue: created.qrValue, phoneNumber: '3001234567', value: '45800', code: 'NIT_1' })
    expect(await gateway.status(access, created.qrValue)).toEqual({ kind: 'CANCELLED', code: '10-455' })
    expect(await gateway.reverse(access, { qrValue: 'otro', amountMinor: BigInt(100), phone: '3001234567' })).toEqual({ kind: 'REJECTED', code: '2-CCSB000079' })
  })

  it.each([['TIMEOUT', 'UNAVAILABLE'], ['NO_NETWORK', 'UNAVAILABLE'], ['HTTP_500', 'UNAVAILABLE'], ['WRONG_MESSAGE', 'UNAVAILABLE'], ['UNKNOWN_CODE', 'UNKNOWN']] as const)('%s nunca es pagado, ni con el pago hecho', async (fault, kind) => {
    const { nequi, gateway } = open()
    const created = await gateway.generate(access, { reference: 'R', amountMinor: BigInt(100) })

    nequi.pay((created as { qrValue: string }).qrValue)
    nequi.fault = fault
    expect((await gateway.status(access, (created as { qrValue: string }).qrValue)).kind).toBe(kind)
  })

  it('un reverso sin respuesta no se confunde con uno que no salió', async () => {
    const { nequi, gateway } = open()
    const input = { qrValue: 'q', amountMinor: BigInt(100), phone: '3001234567' }

    await gateway.probe(access)
    nequi.fault = 'NO_NETWORK'
    expect((await gateway.reverse(access, input)).kind).toBe('NOT_SENT')
    nequi.fault = 'HTTP_500'
    expect((await gateway.reverse(access, input)).kind).toBe('UNCERTAIN')
  })

  it('demasiadas solicitudes: pausa la cuenta, no acusa a las claves y después sigue', async () => {
    let now = 1_000
    let limited = true
    const nequi = new NequiSimulator({ id: 'clave' })
    const gateway = new NequiGateway(async (url, request) => limited ? { kind: 'REPLY', status: 429, body: '' } : await nequi.transport(url, request), () => now)
    const input = { qrValue: 'q', amountMinor: BigInt(100), phone: '3001234567' }

    expect(await gateway.probe(access)).toEqual({ ok: false, code: 'TOKEN_HTTP_429' })
    limited = false
    // Durante la pausa nada sale: un reverso no enviado se puede repetir sin riesgo.
    expect(await gateway.reverse(access, input)).toMatchObject({ kind: 'NOT_SENT' })
    expect(await gateway.status(access, 'q')).toEqual({ kind: 'UNAVAILABLE', code: 'THROTTLED' })
    expect(nequi.calls).toHaveLength(0)
    now += 60_001
    expect((await gateway.generate(access, { reference: 'R', amountMinor: BigInt(100) })).kind).toBe('CREATED')
  })

  it('renueva el token al vencer y no guarda uno rechazado', async () => {
    let now = 1_000
    const { nequi, gateway } = open(() => now)

    expect(await gateway.probe({ ...access, credentials: { ...access.credentials, clientSecret: 'mala' } })).toEqual({ ok: false, code: 'TOKEN_HTTP_403' })
    expect((await gateway.generate(access, { reference: 'R', amountMinor: BigInt(100) })).kind).toBe('CREATED')
    expect((await gateway.generate(access, { reference: 'R', amountMinor: BigInt(100) })).kind).toBe('CREATED')
    // El rechazado y el bueno: el segundo cobro reutiliza el vigente.
    expect(nequi.tokens).toBe(2)
    now += 3_600_000
    expect((await gateway.generate(access, { reference: 'R', amountMinor: BigInt(100) })).kind).toBe('CREATED')
    expect(nequi.tokens).toBe(3)
  })
})

describe('reglas del cobro', () => {
  it('importes exactos, sin redondear lo que dice el proveedor', () => {
    expect([toProviderAmount(BigInt(4_580_000)), toProviderAmount(BigInt(105))]).toEqual(['45800', '1.05'])
    expect(['45800', '45800.5', '45800.00', ' 1 '].map(fromProviderAmount)).toEqual([BigInt(4_580_000), BigInt(4_580_050), BigInt(4_580_000), BigInt(100)])
    expect(['45,800', '1.005', '-1', '', 'NaN', '1e3', 45800, null].map(fromProviderAmount)).toEqual(Array(8).fill(null))
  })
  it('sin identificador o con otro valor no hay evidencia', () => {
    const paid = { kind: 'PAID' as const, code: '35', amountMinor: BigInt(100), externalId: 'M1' }

    expect([evidenceProblem(paid, BigInt(100)), evidenceProblem({ ...paid, externalId: null }, BigInt(100)), evidenceProblem(paid, BigInt(101)), evidenceProblem({ ...paid, amountMinor: null }, BigInt(100))])
      .toEqual([null, 'EXTERNAL_ID_MISSING', 'AMOUNT_MISMATCH', 'AMOUNT_MISMATCH'])
    expect(outstanding(BigInt(10), [{ status: 'HELD', amountMinor: BigInt(4) }, { status: 'REVIEW', amountMinor: BigInt(6) }])).toBe(BigInt(6))
  })
  it('espacia las consultas cuando falla o envejece', () => {
    expect([nextPollDelay(0, 0), nextPollDelay(0, 2), nextPollDelay(0, 50), nextPollDelay(SLOW_AFTER_MS + 1, 0)]).toEqual([5_000, 20_000, 60_000, SLOW_POLL_MS])
  })
  it('un QR soltado se vigila cada vez más espaciado, sin dejar de consultarlo', () => {
    const day = 86_400_000

    expect([watchDelay(0, 0), watchDelay(SLOW_AFTER_MS + 1, 0), watchDelay(day + 1, 0), watchDelay(7 * day + 1, 0), watchDelay(400 * day, 0)]).toEqual([5_000, SLOW_POLL_MS, 3_600_000, day, day])
  })
  it('solo se guarda el mensaje de un error del dominio', () => {
    expect(safeError(new WalletError('X', 'La caja está cerrada'))).toBe('La caja está cerrada')
    expect(safeError(new Error('INSERT INTO clients VALUES (\'Ana\')'), 'No fue posible registrar la venta')).toBe('No fue posible registrar la venta (Error)')
  })
  it('apagado por defecto; QA solo con base aislada; producción solo autorizada', () => {
    expect([{}, { POS_NEQUI_ENVIRONMENT: 'QA' }, { POS_NEQUI_ENVIRONMENT: 'QA', POS_DB_ISOLATION_ROOT: '/tmp/x' }, { POS_NEQUI_ENVIRONMENT: 'QA', POS_DB_ISOLATION_ROOT: '/tmp/x', NODE_ENV: 'production' }, { POS_NEQUI_ENVIRONMENT: 'PRODUCTION' }, { POS_NEQUI_ENVIRONMENT: 'PRODUCTION', POS_NEQUI_ALLOW_PRODUCTION: 'true' }].map(env => walletEnvironment(env as unknown as NodeJS.ProcessEnv)))
      .toEqual([null, null, 'QA', null, null, 'PRODUCTION'])
  })
})
