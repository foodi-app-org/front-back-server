import {
 child, childrenOf, find, readXml, textOf, type XmlElement
} from './xml-reader'

export interface ReceivedLine { code: string | null, description: string, quantity: string, unit: string | null, unitPrice: string, net: string, taxes: Array<{ scheme: string, rate: string | null, amount: string }> }
export interface ReceivedDocument {
  kind: 'INVOICE' | 'CREDIT_NOTE' | 'DEBIT_NOTE'
  /** Tabla 13.1.3: 01 factura de venta, 05 documento soporte, 20 tiquete POS…; null en las notas. */
  typeCode: string | null
  number: string, prefix: string | null, code: string, issueDate: string, dueDate: string | null, currency: string
  supplier: { documentNumber: string, name: string }, customer: { documentNumber: string, name: string }
  lines: ReceivedLine[], subtotal: string, taxTotal: string, total: string
  /** Lo que el emisor adjuntó como respuesta de la DIAN. No sustituye consultar el código: el archivo pudo alterarse. */
  declaredValidated: boolean
  warnings: string[]
}
export class ReceivedDocumentError extends Error {}

const KIND = { Invoice: 'INVOICE', CreditNote: 'CREDIT_NOTE', DebitNote: 'DEBIT_NOTE' } as const
const LINE = { Invoice: ['InvoiceLine', 'InvoicedQuantity'], CreditNote: ['CreditNoteLine', 'CreditedQuantity'], DebitNote: ['DebitNoteLine', 'DebitedQuantity'] } as const
const AMOUNT = /^\d{1,15}(?:\.\d{1,6})?$/
/** Millonésimas: el anexo admite hasta 6 decimales por línea. */
const micro = (value: string): bigint => { const [whole, fraction = ''] = value.split('.')

 return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0')) }
const required = (node: XmlElement, path: string, label: string): string => {
  const value = textOf(node, path)

  if (!value) throw new ReceivedDocumentError(`El documento no trae ${label}`)

  return value
}
const amount = (node: XmlElement, path: string, label: string): string => {
  const value = required(node, path, label)

  if (!AMOUNT.test(value)) throw new ReceivedDocumentError(`El documento trae ${label} con un formato inválido`)

  return value
}
const party = (node: XmlElement | null) => {
  const scheme = child(node, 'PartyTaxScheme')

  return { documentNumber: textOf(scheme, 'CompanyID') ?? '', name: textOf(scheme, 'RegistrationName') ?? textOf(node, 'PartyName/Name') ?? '' }
}
const abs = (value: bigint): bigint => value < 0n ? -value : value

/**
 * Lee una factura o nota de proveedor (suelta o dentro del contenedor AttachedDocument). Solo interpreta: no guarda,
 * no contabiliza y no verifica la firma ni la validez ante la DIAN.
 */
export function readReceivedDocument (source: string): ReceivedDocument {
  let root = readXml(source)
  let declaredValidated = false

  if (root.name === 'AttachedDocument') {
    const embedded = textOf(root, 'Attachment/ExternalReference/Description')

    if (!embedded) throw new ReceivedDocumentError('El contenedor no trae el documento electrónico')
    const response = textOf(root, 'ParentDocumentLineReference/DocumentReference/Attachment/ExternalReference/Description')

    if (response) declaredValidated = textOf(find(readXml(response), 'DocumentResponse'), 'Response/ResponseCode') === '02'
    root = readXml(embedded)
  }
  if (!Object.prototype.hasOwnProperty.call(KIND, root.name)) throw new ReceivedDocumentError('El archivo no es una factura ni una nota electrónica')
  const type = root.name as keyof typeof KIND
  const [lineName, quantityName] = LINE[type]
  const totals = child(root, type === 'DebitNote' ? 'RequestedMonetaryTotal' : 'LegalMonetaryTotal') ?? root
  const warnings: string[] = []
  const lines = childrenOf(root, lineName).map((line): ReceivedLine => ({
    code: textOf(line, 'Item/StandardItemIdentification/ID') ?? textOf(line, 'Item/SellersItemIdentification/ID'), description: textOf(line, 'Item/Description') ?? '',
    quantity: amount(line, quantityName, 'una cantidad'), unit: child(line, quantityName)?.attributes.unitCode ?? null, unitPrice: amount(line, 'Price/PriceAmount', 'un precio'),
    net: amount(line, 'LineExtensionAmount', 'un valor de línea'),
    taxes: childrenOf(line, 'TaxTotal').flatMap(total => childrenOf(total, 'TaxSubtotal')).map(item => ({
      scheme: required(item, 'TaxCategory/TaxScheme/ID', 'el tributo de una línea'), rate: textOf(item, 'TaxCategory/Percent'), amount: amount(item, 'TaxAmount', 'un impuesto')
    }))
  }))

  if (!lines.length) throw new ReceivedDocumentError('El documento no trae líneas')
  const subtotal = amount(totals, 'LineExtensionAmount', 'el subtotal')
  const total = amount(totals, 'PayableAmount', 'el total')
  const taxTotals = childrenOf(root, 'TaxTotal').map(item => amount(item, 'TaxAmount', 'un impuesto total'))
  const taxTotal = taxTotals.reduce((sum, item) => sum + micro(item), 0n)
  const sum = lines.reduce((value, line) => value + micro(line.net), 0n)
  const currency = required(root, 'DocumentCurrencyCode', 'la moneda')
  const number = required(root, 'ID', 'el número')
  const code = required(root, 'UUID', 'el CUFE')

  if (abs(sum - micro(subtotal)) > 2_000_000n) warnings.push('La suma de las líneas no coincide con el subtotal')
  if (currency !== 'COP') warnings.push('El documento está en otra moneda')
  if (!/^[0-9a-f]{96}$/i.test(code)) warnings.push('El código único no tiene el formato oficial')
  if (!find(root, 'Signature')) warnings.push('El documento no está firmado')

  return {
    kind: KIND[type], typeCode: textOf(root, 'InvoiceTypeCode'), number, prefix: textOf(root, 'AccountingSupplierParty/Party/PartyLegalEntity/CorporateRegistrationScheme/ID'), code, currency,
    issueDate: required(root, 'IssueDate', 'la fecha'), dueDate: textOf(root, 'DueDate') ?? textOf(root, 'PaymentMeans/PaymentDueDate'),
    supplier: party(child(root, 'AccountingSupplierParty/Party')), customer: party(child(root, 'AccountingCustomerParty/Party')),
    lines, subtotal, taxTotal: `${taxTotal / 1_000_000n}.${(taxTotal % 1_000_000n).toString().padStart(6, '0').replace(/0{1,4}$/, '')}`, total, declaredValidated, warnings
  }
}
