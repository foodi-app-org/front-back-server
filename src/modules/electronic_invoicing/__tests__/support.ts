import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeCartTotals } from 'exact-cart-totals'

import type { SaleFacts, SoldLineFacts } from '../domain/build-document'
import type { FiscalIssuance, FiscalParty } from '../domain/fiscal-document'

export const ISSUER: FiscalParty = {
  person: 'JURIDICA', documentCode: '31', documentNumber: '900373076', verificationDigit: '4', legalName: 'COMERCIO DE PRUEBA S.A.S.', tradeName: 'Tienda & Café',
  responsibilities: ['R-99-PN'], taxScheme: '01', economicActivity: '4711', email: 'fiscal@test.local', phone: '6010000000',
  address: { municipalityCode: '11001', municipality: 'Bogotá, D.C.', department: 'Bogotá', postalCode: '110111', line: 'Calle 1 # 2-3' }
}
export const CUSTOMER: FiscalParty = {
  person: 'NATURAL', documentCode: '13', documentNumber: '8355990', legalName: 'Ana Peña', responsibilities: ['R-99-PN'], taxScheme: 'ZZ', email: 'ana@test.local'
}
export const SOFTWARE = { id: '56f2ae4e-9812-4fad-9255-08fcfcd5ccb0', pin: '12345', name: 'pos', manufacturerId: '900373076', manufacturerVerificationDigit: '4', manufacturerName: 'FABRICANTE S.A.S.' }
export const ISSUANCE: FiscalIssuance = {
  prefix: 'SETP', number: '990000001', issueDate: '2026-12-24', issueTime: '10:00:00-05:00', environment: 'TEST',
  authorization: { resolution: '18760000001', validFrom: '2019-01-19', validTo: '2030-01-19', from: '990000000', to: '995000000' }
}

export interface Item { price: string, quantity: number, code: string | null, rate?: number, scheme?: string | null, included?: boolean, perUnit?: string, extras?: Array<{ price: string, quantity: number }>, free?: boolean }

/** Venta calculada con el motor real: el módulo fiscal solo transporta ese resultado. */
export function sale (items: Item[], options: { percent?: number, tip?: string } = {}): SaleFacts {
  const rows = items.map((item, index) => ({
    shoppingCartId: `l${index}`, idStore: 's', priceProduct: item.free ? 0 : item.price, cantProducts: item.quantity, free: item.free ?? false,
    ...(item.code ? { tax: { code: item.code, kind: item.perUnit ? 'PER_UNIT' : 'PERCENT', rate: item.rate ?? 0, amountPerUnit: item.perUnit ?? null, included: item.included ?? true } } : {}),
    products: { ProPrice: item.price, free: item.free ?? false, dataExtra: (item.extras ?? []).map((extra, at) => ({ exPid: `e${at}`, extraPrice: extra.price, quantity: extra.quantity })) }
  }))
  const totals = computeCartTotals(rows as never, {
    pricingMode: 'pos', includeLines: true, tip: options.tip ?? '0', globalDiscount: { type: 'PERCENT', value: options.percent ?? 0 } as never
  })

  return {
    saleId: 'sale-1', reference: 'V-1', createdAtMs: 1_800_000_000_000, clientId: null, taxEngineVersion: 1,
    totalProductsPrice: '0', discountAmount: null, netTotal: totals.exact.netTotal, tip: options.tip ?? '0',
    ownDelivery: '0', thirdPartyDelivery: '0', deliveryTaxCode: null, deliveryTax: null, paymentMeans: '10',
    lines: items.map((item, index): SoldLineFacts => ({
      lineId: `l${index}`, code: `P${index}`, barcode: null, name: `Producto ${index} <ñ&>`, quantity: item.quantity, unitPrice: item.free ? '0' : item.price, catalogPrice: item.price,
      free: item.free ?? false, extras: (item.extras ?? []).map(extra => ({ name: 'Extra', quantity: extra.quantity, unitPrice: extra.price })),
      taxCode: item.code, taxKind: item.code ? item.perUnit ? 'PER_UNIT' : 'PERCENT' : null, taxRate: item.rate ?? 0, taxIncluded: item.included ?? true,
      taxBase: item.code ? totals.lines[index].tax!.base : null, taxAmount: item.code ? totals.lines[index].tax!.amount : null,
      taxAmountPerUnit: item.perUnit ?? null, taxFamily: null, taxDianCode: item.scheme === undefined ? '01' : item.scheme, taxSource: 'PRODUCT'
    }))
  }
}

export const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-fiscal-'))
const XSD = path.join(__dirname, 'fixtures/xsd/maindoc')

/** Oráculo externo: libxml2 valida contra los XSD de la caja de herramientas de la DIAN. */
export function xsdErrors (xml: string, root: 'Invoice' | 'CreditNote' | 'AttachedDocument'): string {
  const file = path.join(workdir, 'document.xml')

  fs.writeFileSync(file, xml)
  try {
    execFileSync('xmllint', ['--nonet', '--noout', '--schema', path.join(XSD, `UBL-${root}-2.1.xsd`), file], { stdio: 'pipe' })

    return ''
  } catch (error) { return String((error as { stderr?: Buffer }).stderr) }
}
export const run = (command: string, args: string[], input?: string | Buffer): Buffer => execFileSync(command, args, { input, stdio: ['pipe', 'pipe', 'pipe'] })

const LEAF = '/C=CO/O=Comercio, S.A.S./CN=Firmante'
const identities = new Map<string, { key: string, certificates: string }>()

/** CA y certificado efímeros, generados por ejecución: ninguna clave queda en el repositorio. */
export function testIdentity (subject = LEAF): { key: string, certificates: string } {
  const known = identities.get(subject)

  if (known) return known
  const file = (name: string): string => path.join(workdir, name)

  // Seriales cortos: libxml2 limita xs:integer a 24 dígitos al validar X509SerialNumber (el valor largo es válido en XSD).
  if (!identities.size) run('openssl', ['req', '-x509', '-set_serial', '1001', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/C=CO/O=CA de prueba/CN=CA', '-keyout', file('ca.key'), '-out', file('ca.pem')])
  run('openssl', ['req', '-newkey', 'rsa:2048', '-nodes', '-subj', subject, '-keyout', file('leaf.key'), '-out', file('leaf.csr')])
  run('openssl', ['x509', '-req', '-in', file('leaf.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-set_serial', '1002', '-days', '30', '-out', file('leaf.pem')])
  const identity = { key: fs.readFileSync(file('leaf.key'), 'utf8'), certificates: fs.readFileSync(file('leaf.pem'), 'utf8') + fs.readFileSync(file('ca.pem'), 'utf8') }

  identities.set(subject, identity)

  return identity
}
