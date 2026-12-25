/** @jest-environment node */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { acceptedVersion, afterAttempt } from '../domain/lifecycle'
import { assertRangeUsable, rangeAlerts } from '../domain/numbering'
import type { FiscalRange } from '../domain/ports'
import { FileNumberingFence } from '../infrastructure/security/numbering-fence'
import { SecretVault } from '../infrastructure/security/secret-vault'
import { openIdentity } from '../infrastructure/signature/xades-signer'
import {
 DianGateway, ENDPOINT, type HttpPost, TransportError
} from '../infrastructure/soap/dian-gateway'
import { testIdentity } from './support'

const { key, certificates } = testIdentity()
const identity = openIdentity(key, certificates)
const envelope = (operation: string, inner: string): string => `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><${operation}Response xmlns="http://wcf.dian.colombia"><${operation}Result>${inner}</${operation}Result></${operation}Response></s:Body></s:Envelope>`
const gateway = (post: HttpPost) => new DianGateway('TEST', identity, post)
const ok = (inner: string, status = 200, operation = 'SendBillSync') => gateway(async () => ({ status, body: envelope(operation, inner) }))

describe('respuestas de la DIAN', () => {
  const cases: Array<[string, string, string]> = [
    ['válido con código 00', '<IsValid>true</IsValid><StatusCode>00</StatusCode>', 'ACCEPTED'],
    ['HTTP 200 sin validez', '<IsValid>false</IsValid><StatusCode>99</StatusCode><ErrorMessage><string>Regla: FAD06, Rechazo</string></ErrorMessage>', 'REJECTED'],
    ['válido sin código 00', '<IsValid>true</IsValid><StatusCode>99</StatusCode>', 'REJECTED'],
    ['duplicado: no se presume aceptado', '<IsValid>false</IsValid><StatusCode>99</StatusCode><ErrorMessage><string>Regla: 90, Rechazo: Documento procesado anteriormente.</string></ErrorMessage>', 'SERVICE_FAILURE'],
    ['no encontrado', '<IsValid>false</IsValid><StatusCode>66</StatusCode>', 'NOT_FOUND'],
    ['respuesta vacía', '', 'SERVICE_FAILURE']
  ]

  it.each(cases)('%s', async (_name, inner, kind) => { expect((await ok(inner).send('fv1', '<x/>')).outcome.kind).toBe(kind) })

  it('error HTTP, cuerpo ilegible, DOCTYPE y fallo SOAP nunca son aceptación ni rechazo', async () => {
    const outcome = async (status: number, body: string) => (await gateway(async () => ({ status, body })).send('fv1', '<x/>')).outcome.kind

    expect(await outcome(503, '<html>')).toBe('SERVICE_FAILURE')
    expect(await outcome(200, `<!DOCTYPE a [<!ENTITY b "c">]>${envelope('SendBillSync', '<IsValid>true</IsValid><StatusCode>00</StatusCode>')}`)).toBe('SERVICE_FAILURE')
    const fault = (subcode: string): string => `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><s:Fault><s:Code><s:Value>s:Sender</s:Value><s:Subcode><s:Value>a:${subcode}</s:Value></s:Subcode></s:Code><s:Reason><s:Text>falla</s:Text></s:Reason></s:Fault></s:Body></s:Envelope>`

    expect(await outcome(500, fault('InvalidSecurity'))).toBe('CONFIGURATION')
    expect(await outcome(500, fault('InternalServiceFault'))).toBe('SERVICE_FAILURE')
  })

  it('distingue lo que no salió del equipo de lo que pudo llegar', async () => {
    const failing = (sent: boolean) => gateway(async () => { throw new TransportError(sent, 'corte') }).send('fv1', '<x/>')

    expect((await failing(false)).outcome.kind).toBe('UNREACHABLE')
    expect((await failing(true)).outcome.kind).toBe('SERVICE_FAILURE')
  })

  it('solo habla con el destino oficial por HTTPS y el set de pruebas no existe en producción', async () => {
    const seen: string[] = []

    await gateway(async url => { seen.push(url)

 return { status: 200, body: '' } }).status('abc')
    expect(seen).toEqual([ENDPOINT.TEST])
    expect(Object.values(ENDPOINT).every(url => url.startsWith('https://') && new URL(url).hostname.endsWith('.dian.gov.co'))).toBe(true)
    await expect(new DianGateway('PRODUCTION', identity, async () => { throw new Error('no debe llamar') }).sendTestSet('f', '<x/>', 'id')).rejects.toThrow('habilitación')
  })

  it('set de pruebas: un ZipKey es «recibido», no «validado»', async () => {
    expect(await ok('<ZipKey>zip-1</ZipKey>', 200, 'SendTestSetAsync').sendTestSet('f', '<x/>', 'id')).toMatchObject({ outcome: { kind: 'SERVICE_FAILURE' }, statusCode: 'QUEUED', trackId: 'zip-1' })
  })
})

describe('contingencia', () => {
  it('solo la factura pasa a tipo 04, al quinto fallo y una vez', () => {
    const at = (type: Parameters<typeof afterAttempt>[1], failures: number, already = false) => afterAttempt({ kind: 'SERVICE_FAILURE' }, type, failures, failures, already).contingency

    expect([at('INVOICE', 4), at('INVOICE', 5), at('INVOICE', 6, true), at('POS', 9), at('CREDIT_NOTE', 9)]).toEqual([false, true, false, false, false])
    expect([acceptedVersion(false, false, 'QUERY'), acceptedVersion(true, false, 'QUERY'), acceptedVersion(true, true, 'SEND'), acceptedVersion(true, true, 'QUERY')]).toEqual(['CURRENT', 'PREVIOUS', 'CURRENT', 'UNCONFIRMED'])
  })
})

describe('credenciales y numeración', () => {
  const master = Buffer.alloc(32, 9).toString('base64')
  const previous = process.env.POS_FISCAL_MASTER_KEY

  beforeEach(() => { process.env.POS_FISCAL_MASTER_KEY = master })
  afterAll(() => { if (previous === undefined) delete process.env.POS_FISCAL_MASTER_KEY; else process.env.POS_FISCAL_MASTER_KEY = previous })

  it('un sobre no se abre en otro comercio, con otro nombre, otra clave ni alterado', () => {
    const vault = new SecretVault('a')
    const sealed = vault.seal('pin', '12345')

    expect(vault.open('pin', sealed)).toBe('12345')
    expect(sealed).not.toContain('12345')
    expect(vault.seal('pin', '12345')).not.toBe(sealed)
    expect(() => new SecretVault('b').open('pin', sealed)).toThrow()
    expect(() => vault.open('certificate', sealed)).toThrow()
    expect(() => vault.open('pin', `${sealed.slice(0, -4)}AAAA`)).toThrow()
    process.env.POS_FISCAL_MASTER_KEY = Buffer.alloc(32, 8).toString('base64')
    expect(() => new SecretVault('a').open('pin', sealed)).toThrow()
    process.env.POS_FISCAL_MASTER_KEY = 'corta'
    expect(new SecretVault('a').available).toBe(false)
    expect(() => new SecretVault('a').seal('pin', 'x')).toThrow()
  })

  it('la marca de numeración solo avanza, sobrevive al proceso y una marca dañada detiene', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fence-'))
    const fence = new FileNumberingFence('t', base)

    expect(fence.last('r1')).toBeNull()
    fence.advance('r1', 9n)
    fence.advance('r1', 3n)
    expect(new FileNumberingFence('t', base).last('r1')).toBe(9n)
    expect(() => fence.last('../x')).toThrow()
    fs.writeFileSync(path.join(base, 't', 'r1.seq'), '')
    // Dañada equivale a ausente: `assertRangeUsable` detiene la expedición y conciliar la reescribe.
    expect(fence.last('r1')).toBeNull()
    fence.advance('r1', 20n)
    expect(fence.last('r1')).toBe(20n)
    fs.rmSync(base, { recursive: true })
  })

  it('rango: vigencia, agotamiento, retroceso y alertas', () => {
    const range = { active: true, validFrom: '2026-01-01', validTo: '2026-12-31', fromNumber: 1n, toNumber: 100n, nextNumber: 50n } as FiscalRange
    const code = (change: Partial<FiscalRange>, today = '2026-06-01', last: bigint | null = 0n): string | null => { try { assertRangeUsable({ ...range, ...change }, today, last)

 return null } catch (error) { return (error as { code: string }).code } }

    expect([code({}), code({ active: false }), code({}, '2027-01-01'), code({ nextNumber: 101n }), code({}, '2026-06-01', 50n), code({}, '2026-06-01', 49n), code({}, '2026-06-01', null)]).toEqual([null, 'RANGE_INACTIVE', 'RANGE_EXPIRED', 'RANGE_EXHAUSTED', 'NUMBERING_BEHIND', null, 'NUMBERING_UNFENCED'])
    expect(rangeAlerts({ ...range, nextNumber: 95n }, '2026-12-10')).toEqual(['LOW', 'EXPIRING'])
  })
})
