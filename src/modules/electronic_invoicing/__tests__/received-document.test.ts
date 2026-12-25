/** @jest-environment node */
import { readReceivedDocument } from '../infrastructure/xml/received-document'

const invoice = (total = '119000.00', head = '') => `<?xml version="1.0"?>${head}<Invoice xmlns="urn:x" xmlns:cac="urn:c" xmlns:cbc="urn:b"><cbc:ID>FE12</cbc:ID><cbc:UUID>${'a'.repeat(96)}</cbc:UUID><cbc:IssueDate>2026-12-01</cbc:IssueDate><cbc:DocumentCurrencyCode>COP</cbc:DocumentCurrencyCode>
<cac:AccountingSupplierParty><cac:Party><cac:PartyTaxScheme><cbc:RegistrationName>Proveedor &amp; Cía</cbc:RegistrationName><cbc:CompanyID>900373076</cbc:CompanyID></cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>
<cac:TaxTotal><cbc:TaxAmount>19000.00</cbc:TaxAmount></cac:TaxTotal><cac:LegalMonetaryTotal><cbc:LineExtensionAmount>100000.00</cbc:LineExtensionAmount><cbc:PayableAmount>${total}</cbc:PayableAmount></cac:LegalMonetaryTotal>
<cac:InvoiceLine><cbc:InvoicedQuantity unitCode="94">2</cbc:InvoicedQuantity><cbc:LineExtensionAmount>100000.00</cbc:LineExtensionAmount><cac:TaxTotal><cac:TaxSubtotal><cbc:TaxAmount>19000.00</cbc:TaxAmount><cac:TaxCategory><cbc:Percent>19.00</cbc:Percent><cac:TaxScheme><cbc:ID>01</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal><cac:Item><cbc:Description>Harina</cbc:Description></cac:Item><cac:Price><cbc:PriceAmount>50000.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine></Invoice>`
const attached = (code: string) => `<AttachedDocument><Attachment><ExternalReference><Description><![CDATA[${invoice()}]]></Description></ExternalReference></Attachment><ParentDocumentLineReference><DocumentReference><Attachment><ExternalReference><Description><![CDATA[<ApplicationResponse><DocumentResponse><Response><ResponseCode>${code}</ResponseCode></Response></DocumentResponse></ApplicationResponse>]]></Description></ExternalReference></Attachment></DocumentReference></ParentDocumentLineReference></AttachedDocument>`

describe('lectura de documentos de proveedor', () => {
  it('lee la factura suelta o en su contenedor, y no afirma validez por su cuenta', () => {
    expect(readReceivedDocument(invoice())).toMatchObject({
      kind: 'INVOICE', number: 'FE12', supplier: { documentNumber: '900373076', name: 'Proveedor & Cía' }, subtotal: '100000.00', taxTotal: '19000.00', total: '119000.00', declaredValidated: false,
      lines: [{ quantity: '2', unit: '94', unitPrice: '50000.00', taxes: [{ scheme: '01', rate: '19.00', amount: '19000.00' }] }], warnings: ['El documento no está firmado']
    })
    // El código del tipo distingue una factura (01) de un tiquete POS (20): de él depende el IVA descontable.
    expect(readReceivedDocument(invoice()).typeCode).toBeNull()
    expect(readReceivedDocument(invoice().replace('<cbc:DocumentCurrencyCode>', '<cbc:InvoiceTypeCode>20</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>')).typeCode).toBe('20')
    expect(readReceivedDocument(attached('02')).declaredValidated).toBe(true)
    expect(readReceivedDocument(attached('04')).declaredValidated).toBe(false)
  })

  it('rechaza entidades externas, importes inválidos y archivos ajenos', () => {
    expect(() => readReceivedDocument(invoice('119000.00', '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>'))).toThrow('DOCTYPE')
    expect(() => readReceivedDocument(invoice('-5'))).toThrow('total')
    expect(() => readReceivedDocument(invoice('1e9'))).toThrow('total')
    expect(() => readReceivedDocument('<html/>')).toThrow('no es una factura')
  })
})
