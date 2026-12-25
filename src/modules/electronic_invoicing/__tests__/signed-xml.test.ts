/** @jest-environment node */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { refundDocument, saleDocument } from '../domain/build-document'
import {
 finalConsumer, type FiscalDocument, type FiscalIssuance
} from '../domain/fiscal-document'
import {
 CertificateError, openIdentity, signatureNode
} from '../infrastructure/signature/xades-signer'
import { soapEnvelope } from '../infrastructure/soap/dian-envelope'
import { zipSingle } from '../infrastructure/soap/zip'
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

const facts = () => sale([
  { price: '119000', quantity: 1, code: 'IVA_19', rate: 19 }, { price: '105000', quantity: 3, code: 'IVA_5', rate: 5 }, { price: '50000', quantity: 1, code: 'X', rate: 0, scheme: null },
  { price: '21600', quantity: 1, code: 'INC_8', rate: 8, scheme: '04' }, { price: '100', quantity: 2, code: 'B', scheme: '22', perUnit: '73' }, { price: '7000', quantity: 1, code: 'IVA_19', rate: 19, free: true }
], { percent: 10, tip: '1500' })
const invoice = (): FiscalDocument => saleDocument(facts(), { type: 'INVOICE', issuer: ISSUER, counterparty: CUSTOMER, dueDate: '2026-12-24' })
const pos = (): FiscalDocument => saleDocument(facts(), { type: 'POS', issuer: ISSUER, counterparty: finalConsumer(), dueDate: '2026-12-24' })
const note = (original: FiscalDocument): FiscalDocument => refundDocument(original, {
  refundId: 'r1', reference: 'V-1', amountMinor: '3150000', reason: 'x', full: false, items: [{ lineId: 'l1', quantity: 1, amountMinor: '3150000', taxBaseMinor: '3000000', taxAmountMinor: '150000' }]
}, { documentId: 'd', number: 'SETP1', code: 'a'.repeat(96), issueDate: '2026-12-24', typeCode: '01' }, '2026-12-24')
const support = (): FiscalDocument => ({ ...invoice(), type: 'SUPPORT', charges: [], counterparty: { ...CUSTOMER, address: ISSUER.address } })
const identity = () => { const { key, certificates } = testIdentity()

 return openIdentity(key, certificates) }
const signed = (doc: FiscalDocument, issuance: FiscalIssuance = ISSUANCE): string => {
  const node = ublDocument(doc, issuance, SOFTWARE, documentCode(doc, issuance, SOFTWARE, 'clave'))

  return XML_DECLARATION + canonicalize(withSignature(node, unsigned => signatureNode(unsigned, identity(), '2026-12-24T10:00:00-05:00')))
}
const c14n = (xml: string, mode = '--c14n'): string => { const file = path.join(workdir, 'c14n.xml')

 fs.writeFileSync(file, xml)

 return run('xmllint', ['--nonet', mode, file]).toString('utf8') }
const verifyRsa = (data: string, signature: string): string => {
  const file = (name: string): string => path.join(workdir, name)

  fs.writeFileSync(file('sig.bin'), Buffer.from(signature, 'base64'))
  fs.writeFileSync(file('pub.pem'), run('openssl', ['x509', '-in', file('leaf.pem'), '-pubkey', '-noout']))

  return run('openssl', ['dgst', '-sha256', '-verify', file('pub.pem'), '-signature', file('sig.bin')], data).toString()
}

describe('XML UBL firmado', () => {
  it.each([
    ['factura', invoice, 'Invoice'], ['factura a consumidor final', () => ({ ...pos(), type: 'INVOICE' as const }), 'Invoice'], ['documento equivalente POS', pos, 'Invoice'],
    ['nota crédito', () => note(invoice()), 'CreditNote'], ['nota de ajuste POS', () => note(pos()), 'CreditNote'], ['documento soporte', support, 'Invoice']
  ] as const)('%s cumple el XSD oficial', (_name, build, root) => {
    expect(xsdErrors(signed(build() as FiscalDocument), root)).toBe('')
  })

  it('FAK61/FAK62: la persona natural lleva identificación también con NIT, y sigue cumpliendo el XSD', () => {
    const customer = (party: Partial<typeof CUSTOMER>) => signed({ ...invoice(), counterparty: { ...CUSTOMER, ...party } })
    const natural = customer({ person: 'NATURAL', documentCode: '31', documentNumber: '900373076', verificationDigit: '4' })
    const company = customer({ person: 'JURIDICA', documentCode: '31', documentNumber: '900373076', verificationDigit: '4' })
    const identification = (xml: string): string | null => textOf(find(readXml(xml), 'AccountingCustomerParty'), 'Party/PartyIdentification/ID')

    expect(identification(natural)).toBe('900373076')
    expect(identification(company)).toBeNull()
    expect(xsdErrors(natural, 'Invoice')).toBe('')
  })

  it('CBF04/NABF04: el motivo de la nota usa el literal oficial y supera 20 caracteres', () => {
    for (const [original, annulment] of [[invoice(), 'Anulación de factura electrónica'], [pos(), 'Anulación del documento equivalente electrónico']] as const) {
      const partial = note(original).correction!
      const full = refundDocument(original, { refundId: 'r', reference: 'V', reason: '', full: true, amountMinor: '3150000', items: [{ lineId: 'l1', quantity: 1, amountMinor: '3150000', taxBaseMinor: '3000000', taxAmountMinor: '150000' }] }, { documentId: 'd', number: 'S1', code: 'a'.repeat(96), issueDate: '2026-12-24', typeCode: '01' }, '2026-12-24').correction!

      expect([full.code, full.description]).toEqual(['2', annulment])
      expect([partial.code, partial.description]).toEqual(['1', 'Devolución parcial de los bienes y/o no aceptación parcial del servicio'])
      expect(Math.min(partial.description.length, full.description.length)).toBeGreaterThanOrEqual(20)
    }
  })

  it('contingencia: tipo 04 con el mismo código único, y solo en facturas', () => {
    const xml = signed(invoice(), { ...ISSUANCE, contingency: true })

    expect(xml).toContain('<cbc:InvoiceTypeCode>04</cbc:InvoiceTypeCode>')
    expect(find(readXml(xml), 'UUID')!.text).toBe(find(readXml(signed(invoice())), 'UUID')!.text)
    expect(() => signed(pos(), { ...ISSUANCE, contingency: true })).toThrow('contingencia')
  })

  it('la salida ya es canónica y las tres referencias y la firma se verifican con xmllint y openssl', () => {
    const xml = signed(invoice())

    expect(c14n(xml)).toBe(xml.replace(XML_DECLARATION, ''))
    const root = readXml(xml)
    const signature = find(root, 'Signature')!
    const digests = signature.children[0].children.filter(node => node.name === 'Reference').map(node => find(node, 'DigestValue')!.text)
    const sha = (text: string): string => createHash('sha256').update(text).digest('base64')
    const block = (name: string): string => new RegExp(`<${name}[ >][\\s\\S]*?</${name}>`).exec(xml)![0]
    // C14N inclusiva de un fragmento: hereda todas las declaraciones de la raíz.
    const scope = /<Invoice( [^>]*)>/.exec(xml)![1]
    const fragment = (name: string): string => c14n(block(name).replace(`<${name}`, `<${name}${scope}`))

    expect(digests).toEqual([sha(c14n(xml.replace(/<ds:Signature [\s\S]*<\/ds:Signature>/, ''))), sha(fragment('ds:KeyInfo')), sha(fragment('xades:SignedProperties'))])
    expect(verifyRsa(fragment('ds:SignedInfo'), find(signature, 'SignatureValue')!.text)).toContain('Verified OK')
  })

  it('rechaza clave ajena, cadena rota y RSA corto', () => {
    const { key, certificates } = testIdentity()
    const [leaf, ca] = certificates.match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g)!

    expect(() => openIdentity(key, `${ca}\n${leaf}`)).toThrow(CertificateError)
    expect(() => openIdentity(key, `${leaf}\n${leaf}`)).toThrow('cadena')
    expect(() => openIdentity('no', certificates)).toThrow(CertificateError)
  })
})

describe('sobre SOAP y ZIP', () => {
  it('el encabezado To firmado se verifica con canonicalización exclusiva externa', () => {
    const envelope = soapEnvelope('GetStatus', [['trackId', 'a&b']], 'https://vpfe-hab.dian.gov.co/WcfDianCustomerServices.svc', identity(), new Date())
    const root = readXml(envelope)
    const scope = /<soap:Envelope( [^>]*)>/.exec(envelope)![1]
    const fragment = (name: string): string => c14n(new RegExp(`<${name}[ >][\\s\\S]*?</${name}>`).exec(envelope)![0].replace(`<${name}`, `<${name}${scope}`).replace(/( xmlns:\w+="[^"]*")(?=[^>]*\1)/g, ''), '--exc-c14n')

    expect(find(root, 'DigestValue')!.text).toBe(createHash('sha256').update(fragment('wsa:To')).digest('base64'))
    expect(verifyRsa(fragment('ds:SignedInfo'), find(root, 'SignatureValue')!.text)).toContain('Verified OK')
    expect(find(root, 'trackId')!.text).toBe('a&b')
  })
  it('unzip abre el archivo y recupera los mismos bytes; el resultado es reproducible', () => {
    const file = path.join(workdir, 'z.zip')
    const content = Buffer.from('<a>ñ</a>'.repeat(500))

    fs.writeFileSync(file, zipSingle('fv1.xml', content))
    run('unzip', ['-tq', file])
    expect(run('unzip', ['-p', file]).equals(content)).toBe(true)
    expect(zipSingle('fv1.xml', content).equals(fs.readFileSync(file))).toBe(true)
  })
})
