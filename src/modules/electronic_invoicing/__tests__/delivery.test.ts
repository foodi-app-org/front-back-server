/** @jest-environment node */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { EmailNotSentError } from '@shared/infrastructure/mail/email-sender.port'

import { checkParty } from '../application/fiscal-admin.service'
import {
 type DeliveryDeps, emailBody, emailSubject, FiscalDeliveryService
} from '../application/fiscal-delivery'
import { receiptDocument } from '../application/receipt-document'
import { saleDocument } from '../domain/build-document'
import { emailOf, maskEmail } from '../domain/email'
import { manualNoteAllowed } from '../domain/external-note'
import type { FiscalDocumentType } from '../domain/fiscal-document'
import { CredentialError, type StoredDocument } from '../domain/ports'
import { openIdentity, signatureNode } from '../infrastructure/signature/xades-signer'
import { attachedDocument, ContainerError } from '../infrastructure/xml/attached-document'
import { readReceivedDocument } from '../infrastructure/xml/received-document'
import {
 documentCode, ublDocument, withSignature
} from '../infrastructure/xml/ubl-document'
import { canonicalize, XML_DECLARATION } from '../infrastructure/xml/xml-node'
import {
 find, readXml, textOf
} from '../infrastructure/xml/xml-reader'
import {
 CUSTOMER, ISSUANCE, ISSUER, run, sale, SOFTWARE, testIdentity, workdir, xsdErrors
} from './support'

const RESPONSE = '<ApplicationResponse xmlns="urn:x" xmlns:cbc="urn:b" xmlns:cac="urn:a"><cbc:IssueDate>2026-12-24</cbc:IssueDate><cbc:IssueTime>10:00:05-05:00</cbc:IssueTime><cac:DocumentResponse><cac:Response><cbc:ResponseCode>02</cbc:ResponseCode></cac:Response></cac:DocumentResponse></ApplicationResponse>'
const AT = { date: '2026-12-24', time: '10:01:00-05:00' }
const identity = () => { const { key, certificates } = testIdentity()

 return openIdentity(key, certificates) }
const stored = (type: FiscalDocumentType = 'INVOICE', change: Partial<StoredDocument> = {}): StoredDocument => {
  const snapshot = saleDocument(sale([{ price: '119000', quantity: 1, code: 'IVA_19', rate: 19 }]), { type: type as 'INVOICE', issuer: ISSUER, counterparty: CUSTOMER, dueDate: '2026-12-24' })
  const code = documentCode(snapshot, ISSUANCE, SOFTWARE, 'clave')

  return {
    id: 'd1', fullNumber: 'SETP990000001', code, status: 'ACCEPTED', contingency: false, environment: 'PRODUCTION', docType: type, reference: 'V-1', snapshot, issuance: { ...ISSUANCE, environment: 'PRODUCTION' }, fileName: 'fv09003730760002600000001',
    xml: XML_DECLARATION + canonicalize(ublDocument(snapshot, ISSUANCE, SOFTWARE, code)), applicationResponse: RESPONSE, ...change
  } as unknown as StoredDocument
}
const container = (document: StoredDocument): string => XML_DECLARATION + canonicalize(withSignature(attachedDocument(document, AT), unsigned => signatureNode(unsigned, identity(), `${AT.date}T${AT.time}`)))

describe('contenedor para el adquiriente', () => {
  it.each(['INVOICE', 'POS'] as const)('%s: cumple el XSD y conserva intactos el documento y la respuesta de la DIAN', type => {
    const document = stored(type)
    const xml = container(document)
    const root = readXml(xml)

    expect(xsdErrors(xml, 'AttachedDocument')).toBe('')
    expect(find(root, 'Attachment') && textOf(root, 'Attachment/ExternalReference/Description')).toBe(document.xml.trim())
    expect(textOf(root, 'ParentDocumentLineReference/DocumentReference/Attachment/ExternalReference/Description')).toBe(RESPONSE)
    expect(textOf(root, 'ParentDocumentLineReference/DocumentReference/ResultOfVerification/ValidationResultCode')).toBe('02')
    expect(xml).toContain(`<cbc:UUID schemeName="${type === 'INVOICE' ? 'CUFE' : 'CUDE'}-SHA384">${document.code}</cbc:UUID>`)
  })

  it('la firma cubre el contenedor completo y cualquier receptor puede leerlo', () => {
    const xml = container(stored())
    const file = path.join(workdir, 'container.xml')

    fs.writeFileSync(file, xml.replace(/<ds:Signature [\s\S]*<\/ds:Signature>/, ''))
    const digest = createHash('sha256').update(run('xmllint', ['--nonet', '--c14n', file])).digest('base64')

    expect(find(find(readXml(xml), 'SignedInfo')!, 'DigestValue')!.text).toBe(digest)
    expect(readReceivedDocument(xml)).toMatchObject({ kind: 'INVOICE', declaredValidated: true, number: 'SETP990000001', total: '119000.00' })
  })

  it.each([
    ['sin validar', { status: 'READY' }], ['sin respuesta guardada', { applicationResponse: null }], ['respuesta sin resultado', { applicationResponse: '<ApplicationResponse/>' }], ['respuesta ilegible', { applicationResponse: 'x' }],
    ['respuesta con fecha y hora pero sin código', { applicationResponse: RESPONSE.replace('<cbc:ResponseCode>02</cbc:ResponseCode>', '') }], ['nota o tiquete marcado en contingencia', { status: 'UNCERTAIN', contingency: true, docType: 'POS' }],
    ['contingencia con el número en conflicto', { status: 'UNCERTAIN', contingency: true, duplicate: 'CONFIRMED' }]
  ])('no se construye %s', (_name, change) => { expect(() => attachedDocument(stored('INVOICE', change as never), AT)).toThrow(ContainerError) })
})

describe('factura en contingencia', () => {
  const pending = () => stored('INVOICE', { status: 'UNCERTAIN', contingency: true, applicationResponse: null })

  it('el contenedor va sin la respuesta de la DIAN, cumple el XSD y no se declara validado', () => {
    const document = pending()
    const xml = container(document)

    expect(xsdErrors(xml, 'AttachedDocument')).toBe('')
    expect(textOf(readXml(xml), 'Attachment/ExternalReference/Description')).toBe(document.xml.trim())
    expect(xml).not.toContain('ApplicationResponse')
    expect(xml).not.toContain('ResultOfVerification')
    expect(readReceivedDocument(xml)).toMatchObject({ kind: 'INVOICE', declaredValidated: false })
  })

  it('una vez validada vuelve a llevar la respuesta', () => { expect(container(stored('INVOICE', { contingency: true }))).toContain('<cbc:ValidationResultCode>02') })

  it('el correo no afirma una validación que no existe', () => {
    expect(emailBody(pending())).toContain('la DIAN aún no lo ha validado')
    expect(emailBody(pending())).not.toContain('y la validación de la DIAN')
    expect(emailBody(stored())).toContain('y la validación de la DIAN')
  })
})

describe('nota registrada a mano', () => {
  const facts = { environment: 'PRODUCTION' as const, status: 'PENDING' as const, enabled: true, notes: [], sale: { status: 'ISSUED' as const, document: 'ACCEPTED' as const } }

  it.each([
    ['el sistema la expedirá', {}, false], ['la venta aún se valida', { sale: { status: 'ISSUED', document: 'UNCERTAIN' } }, false], ['la venta se está reexpidiendo', { sale: { status: 'PENDING', document: 'REJECTED' } }, false],
    ['venta rechazada sin reexpedir', { sale: { status: 'ISSUED', document: 'REJECTED' } }, true], ['venta bloqueada', { sale: { status: 'BLOCKED', document: null } }, true], ['nota bloqueada', { status: 'BLOCKED' }, true],
    ['módulo apagado', { enabled: false }, true], ['apagado con nota en camino', { enabled: false, status: 'ISSUED', notes: ['UNCERTAIN'] }, false], ['apagado con nota aceptada', { enabled: false, status: 'ISSUED', notes: ['REJECTED', 'ACCEPTED'] }, false],
    ['nota rechazada, encendido', { status: 'ISSUED', notes: ['REJECTED'] }, false], ['nota rechazada, apagado', { enabled: false, status: 'ISSUED', notes: ['REJECTED'] }, true],
    ['de pruebas', { environment: 'TEST', status: 'ISSUED', notes: ['ACCEPTED'] }, true], ['descartada', { status: 'SKIPPED' }, true], ['sin venta registrada', { sale: null }, false]
  ])('%s → %#', (_name, change, expected) => { expect(manualNoteAllowed({ ...facts, ...change } as never)).toBe(expected) })
})

describe('correo válido', () => {
  it('un solo criterio al guardar y al entregar, sin costo cuadrático', () => {
    const party = (email: string) => () => checkParty({ ...CUSTOMER, email }, () => '0')

    for (const bad of ['a@b', 'a;b@c.co', '"a"@b.co', 'a@b.co, c@d.co', `${'a'.repeat(200)}@b.co`]) { expect(emailOf(bad)).toBeNull(); expect(party(bad)).toThrow() }
    expect(party(' ana@test.local ')().email).toBe('ana@test.local')
    const started = Date.now()

    expect(emailOf(`a@${'.'.repeat(400_000)}@`)).toBeNull()
    expect(Date.now() - started).toBeLessThan(200)
  })

  it('enmascara conservando el dominio', () => {
    expect(maskEmail('juan@dominio.co')).toBe('j***@dominio.co')
    expect(maskEmail('sin-arroba')).toBe('***')
  })
})

describe('correo al adquiriente', () => {
  const service = (document: StoredDocument | null, change: Partial<DeliveryDeps> = {}) => {
    const log: string[] = []
    const mails: Array<Parameters<DeliveryDeps['send']>[0]> = []
    const deps: DeliveryDeps = {
      document: async () => document, open: async row => { log.push(`open:${row.source}:${row.status}:${row.recipient}`)

 return { id: 'r1', attempts: 1 } },
      close: async (_id, status, message) => { log.push(`close:${status}:${message ?? ''}`) }, container: async () => ({ fileName: 'ad1.zip', content: Buffer.from('zip') }),
      issuerEmail: async () => 'comercio@test.local', mailReady: () => true, send: async mail => { log.push('send'); mails.push(mail) }, ...change
    }

    return { log, mails, deliver: new FiscalDeliveryService(deps) }
  }

  it('asunto reglado, sin separadores ni saltos que lo rompan', () => {
    const document = stored()

    expect(emailSubject(document)).toBe('900373076;COMERCIO DE PRUEBA S.A.S.;SETP990000001;01;Tienda & Café')
    document.snapshot.issuer = { ...ISSUER, legalName: 'A;B\r\nBcc: x@y.z', tradeName: null as never }
    expect(emailSubject(document)).toBe('900373076;A B Bcc: x@y.z;SETP990000001;01;A B Bcc: x@y.z')
    expect(emailSubject({ ...document, contingency: true }).split(';')[3]).toBe('04')
  })

  it('el cuerpo escapa los datos del comercio', () => {
    const document = stored()

    document.snapshot.issuer = { ...ISSUER, tradeName: '<img src=x>' }
    expect(emailBody(document)).toContain('&lt;img src=x&gt;')
    expect(emailBody(document)).not.toContain('<img')
  })

  it('registra el intento antes de enviar y adjunta un único ZIP', async () => {
    const { log, mails, deliver } = service(stored())

    expect(await deliver.send('d1', null, 'MANUAL', 'u')).toBe('SENT')
    expect(log).toEqual(['open:MANUAL:SENDING:ana@test.local', 'send', 'close:SENT:'])
    expect(mails[0].attachments).toEqual([{ filename: 'ad1.zip', content: Buffer.from('zip') }])
  })

  it('un fallo del correo queda registrado y no se reintenta', async () => {
    const { log, deliver } = service(stored(), { send: async () => { throw new Error('SMTP') } })

    expect(await deliver.send('d1', null, 'AUTO', 'system')).toBe('FAILED')
    expect(log).toEqual(['open:AUTO:SENDING:ana@test.local', 'close:FAILED:SMTP'])
  })

  it.each([[1, 5], [2, 30], [3, 60], [4, 120], [5, 120], [30, 120]])('intento automático %i que no llegó a salir: espera %s minutos', async (attempts, minutes) => {
    const waits: Array<number | null> = []
    const change = { open: async () => ({ id: 'r1', attempts }), close: async (_id: string, _status: string, _message: string | null, wait: number | null) => { waits.push(wait) }, send: async () => { throw new EmailNotSentError('sin conexión') } }

    expect(await service(stored(), change).deliver.send('d1', null, 'AUTO', 'system')).toBe('NOT_SENT')
    // A mano no se repite solo; con resultado desconocido, tampoco.
    await service(stored(), change).deliver.send('d1', null, 'MANUAL', 'u')
    await service(stored(), { ...change, send: async () => { throw new Error('corte tras DATA') } }).deliver.send('d1', null, 'AUTO', 'system')
    expect(waits).toEqual([minutes * 60_000, null, null])
  })

  it('lo que le falta al documento queda como fallido con el motivo; lo que falta en el equipo detiene la pasada', async () => {
    const opened: unknown[] = []
    const open: DeliveryDeps['open'] = async row => { opened.push(row)

 return { id: 'r1', attempts: 0 } }
    const auto = (document: StoredDocument, change: Partial<DeliveryDeps> = {}) => service(document, { open, ...change }).deliver.send('d1', null, 'AUTO', 'system')
    const badEmail = stored()

    badEmail.snapshot = { ...badEmail.snapshot, counterparty: { ...badEmail.snapshot.counterparty, email: 'ana@' } }
    expect(await auto(badEmail)).toBe('FAILED')
    expect(await auto(stored(), { container: async () => { throw new ContainerError('sin respuesta') } })).toBe('FAILED')
    expect(await auto(stored(), { container: async () => ({ fileName: 'x.zip', content: Buffer.alloc(2 * 1024 * 1024 + 1) }) })).toBe('FAILED')
    expect(opened).toEqual([
      expect.objectContaining({ status: 'FAILED', recipient: 'ana@', message: expect.stringContaining('no es válido') }), expect.objectContaining({ status: 'FAILED', message: 'sin respuesta' }), expect.objectContaining({ status: 'FAILED', message: expect.stringContaining('2 MB') })
    ])
    await expect(auto(stored(), { mailReady: () => false })).rejects.toMatchObject({ code: 'MAIL_NOT_CONFIGURED' })
    await expect(auto(stored(), { container: async () => { throw new CredentialError('vencido') } })).rejects.toThrow('vencido')
    expect(opened).toHaveLength(3)
  })

  it('la automática no entrega lo que no se sabe qué versión validó la DIAN, ni una contingencia; a mano sí', async () => {
    for (const change of [{ contingency: true, versionUnconfirmed: true }, { status: 'UNCERTAIN' as const, contingency: true }]) {
      const { log, deliver } = service(stored('INVOICE', change))

      expect(await deliver.send('d1', null, 'AUTO', 'system')).toBe('SKIPPED')
      expect(log).toEqual([])
      expect(await deliver.send('d1', null, 'MANUAL', 'u')).toBe('SENT')
    }
  })

  it('sin permiso de finanzas solo sale al correo registrado', async () => {
    const { mails, deliver } = service(stored())

    await expect(deliver.send('d1', 'otro@test.local', 'MANUAL', 'u', true)).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED' })
    expect(mails).toHaveLength(0)
    expect(await deliver.send('d1', null, 'MANUAL', 'u', true)).toBe('SENT')
    expect(await deliver.send('d1', 'ANA@test.local', 'MANUAL', 'u', true)).toBe('SENT')
    expect(mails.map(mail => mail.to)).toEqual(['ana@test.local', 'ana@test.local'])
    const anonymous = stored()

    anonymous.snapshot = { ...anonymous.snapshot, counterparty: { ...anonymous.snapshot.counterparty, email: undefined } }
    await expect(service(anonymous).deliver.send('d1', 'otro@test.local', 'MANUAL', 'u', true)).rejects.toMatchObject({ code: 'RECIPIENT_NOT_ALLOWED' })
  })

  it('si otra pasada ya abrió la entrega automática no envía otro correo', async () => {
    const { mails, deliver } = service(stored(), { open: async () => null })

    expect(await deliver.send('d1', null, 'AUTO', 'system')).toBe('SKIPPED')
    expect(mails).toHaveLength(0)
  })

  it.each([
    ['DOCUMENT_NOT_FOUND', null, null, {}], ['EMAIL', stored(), 'a@b.co, c@d.co', {}], ['NOT_ACCEPTED', stored('INVOICE', { status: 'UNCERTAIN' }), null, {}],
    ['TEST_RECIPIENT', stored('INVOICE', { environment: 'TEST' }), null, {}], ['MAIL_NOT_CONFIGURED', stored(), null, { mailReady: () => false }],
    ['TOO_LARGE', stored(), null, { container: async () => ({ fileName: 'x.zip', content: Buffer.alloc(2 * 1024 * 1024 + 1) }) }]
  ])('%s: no envía ni deja registro', async (code, document, to, change) => {
    const { log, deliver } = service(document, change)

    await expect(deliver.send('d1', to, 'MANUAL', 'u')).rejects.toMatchObject({ code })
    expect(log).toEqual([])
  })

  it('en pruebas llega solo al correo actual del comercio, aunque cambiara después de expedir', async () => {
    const { mails, deliver } = service(stored('INVOICE', { environment: 'TEST' }), { issuerEmail: async () => 'Nuevo@test.local' })

    expect(await deliver.send('d1', 'nuevo@test.local', 'MANUAL', 'u')).toBe('SENT')
    expect(mails.map(mail => mail.to)).toEqual(['nuevo@test.local'])
    const none = service(stored('INVOICE', { environment: 'TEST' }), { issuerEmail: async () => null })

    await expect(none.deliver.send('d1', 'nuevo@test.local', 'MANUAL', 'u')).rejects.toMatchObject({ code: 'TEST_RECIPIENT' })
  })
})

describe('documento en el comprobante', () => {
  it('lleva lo obligatorio de la representación gráfica; un rechazado no respalda la venta', () => {
    const view = receiptDocument(stored(), ['NC1'])!

    expect(view).toMatchObject({ number: 'SETP990000001', codeName: 'CUFE', official: true, notice: 'Documento validado por la DIAN', adjustments: ['NC1'] })
    expect(view.details.map(row => row.label)).toEqual(expect.arrayContaining(['Emisor', 'NIT', 'Adquirente', 'Forma de pago', 'Autorización']))
    expect(receiptDocument(stored('INVOICE', { environment: 'TEST' }))!.official).toBe(false)
    expect(receiptDocument(stored('INVOICE', { status: 'REJECTED' }))).toBeNull()
    // Sin validar no es oficial, salvo la factura en contingencia; con el número en conflicto no hay documento.
    expect(receiptDocument(stored('INVOICE', { status: 'UNCERTAIN' }))!.official).toBe(false)
    expect(receiptDocument(stored('INVOICE', { status: 'UNCERTAIN', contingency: true }))!.official).toBe(true)
    expect(receiptDocument(stored('INVOICE', { status: 'UNCERTAIN', contingency: true, duplicate: 'CONFIRMED' }))).toBeNull()
  })
})
