import {
  big, CONTINGENCY_TYPE_CODE, divHalfUp, type FiscalAddress, type FiscalDocument, type FiscalDocumentType, type FiscalIssuance, type FiscalLine,
  type FiscalParty, type FiscalTaxTotal, fullNumber, isAdjustment, isFinalConsumer, money, TAX_SCHEME_NAME, TYPE_CODE
} from '../../domain/fiscal-document'
import {
 cude, cuds, cufe, softwareSecurityCode, verificationUrl
} from '../../domain/unique-codes'
import { DS, XADES } from '../signature/xades-signer'
import { el, type XmlNode } from './xml-node'

const UBL = 'urn:oasis:names:specification:ubl:schema:xsd:'
const AGENCY = { schemeAgencyID: '195', schemeAgencyName: 'CO, DIAN (Dirección de Impuestos y Aduanas Nacionales)' }
const DIAN_ID = '800197268'
const COP = { currencyID: 'COP' }
const PROFILE: Readonly<Record<FiscalDocumentType, string>> = {
  INVOICE: 'DIAN 2.1: Factura Electrónica de Venta',
  POS: 'DIAN 2.1: Documento Equivalente POS',
  CREDIT_NOTE: 'DIAN 2.1: Nota Crédito de Factura Electrónica de Venta',
  POS_ADJUSTMENT: 'DIAN 2.1: Nota de ajuste crédito al documento equivalente',
  SUPPORT: 'DIAN 2.1: documento soporte en adquisiciones efectuadas a no obligados a facturar.',
  SUPPORT_ADJUSTMENT: 'DIAN 2.1: Nota de ajuste al documento soporte en adquisiciones efectuadas a sujetos no obligados a expedir factura o documento equivalente'
}

export const CODE_SCHEME: Readonly<Record<FiscalDocumentType, 'CUFE-SHA384' | 'CUDE-SHA384' | 'CUDS-SHA384'>> = {
  INVOICE: 'CUFE-SHA384', POS: 'CUDE-SHA384', CREDIT_NOTE: 'CUDE-SHA384', POS_ADJUSTMENT: 'CUDE-SHA384', SUPPORT: 'CUDS-SHA384', SUPPORT_ADJUSTMENT: 'CUDS-SHA384'
}
/** 10 estándar; 20 nota que referencia el documento (tablas 13.1.5.1 y 13.1.5.2). */
const operationCode = (type: FiscalDocumentType): string => type === 'CREDIT_NOTE' || type === 'POS_ADJUSTMENT' ? '20' : '10'

export interface SoftwareRegistration { id: string, pin: string, name: string, manufacturerId: string, manufacturerVerificationDigit: string, manufacturerName: string }

/** Código único del documento. `technicalKey` solo existe en rangos de factura. */
export function documentCode (doc: FiscalDocument, issuance: FiscalIssuance, software: Pick<SoftwareRegistration, 'pin'>, technicalKey: string | null): string {
  const tax = (scheme: string): string => money(String(doc.taxes.filter(row => row.scheme === scheme).reduce((total, row) => total + big(row.amount), 0n)))
  const input = {
    number: fullNumber(issuance), issueDate: issuance.issueDate, issueTime: issuance.issueTime, lineTotal: money(doc.totals.lines),
    vat: tax('01'), consumption: tax('04'), ica: '0.00', total: money(doc.totals.payable),
    issuerId: doc.issuer.documentNumber, counterpartyId: doc.counterparty.documentNumber, environment: issuance.environment
  }

  if (doc.type === 'INVOICE') {
    if (!technicalKey) throw new Error('El rango de factura no tiene clave técnica')

    return cufe(input, technicalKey)
  }

  return CODE_SCHEME[doc.type] === 'CUDS-SHA384' ? cuds(input, software.pin) : cude(input, software.pin)
}

const amount = (name: string, value: string): XmlNode => el(name, money(value), COP)
const percent = (rate: string): string => { const [whole, fraction = ''] = rate.split('.')

 return `${whole}.${fraction.padEnd(2, '0')}` }
const identified = (name: string, party: Pick<FiscalParty, 'documentNumber' | 'documentCode' | 'verificationDigit'>): XmlNode =>
  el(name, party.documentNumber, { ...AGENCY, schemeID: party.documentCode === '31' ? party.verificationDigit : null, schemeName: party.documentCode })
const address = (name: string, value: FiscalAddress): XmlNode => el(name, [
  el('cbc:ID', value.municipalityCode), el('cbc:CityName', value.municipality), value.postalCode && el('cbc:PostalZone', value.postalCode),
  el('cbc:CountrySubentity', value.department), el('cbc:CountrySubentityCode', value.municipalityCode.slice(0, 2)),
  el('cac:AddressLine', el('cbc:Line', value.line)),
  el('cac:Country', [el('cbc:IdentificationCode', 'CO'), el('cbc:Name', 'Colombia', { languageID: 'es' })])
])
const scheme = (code: string): XmlNode => el('cac:TaxScheme', [el('cbc:ID', code), el('cbc:Name', TAX_SCHEME_NAME[code])])
const party = (name: string, value: FiscalParty, doc: FiscalDocument, prefix: string | null): XmlNode => {
  const final = isFinalConsumer(value)
  // El documento equivalente fija IVA (01) para «Consumidor final»; la factura, «No aplica».
  const taxCode = final && (doc.type === 'POS' || doc.type === 'POS_ADJUSTMENT') ? '01' : value.taxScheme

  return el(name, [
    el('cbc:AdditionalAccountID', value.person === 'JURIDICA' ? '1' : '2'),
    el('cac:Party', [
      value.economicActivity && el('cbc:IndustryClassificationCode', value.economicActivity),
      value.person === 'NATURAL' && el('cac:PartyIdentification', identified('cbc:ID', value)),
      el('cac:PartyName', el('cbc:Name', value.tradeName ?? value.legalName)),
      value.address && el('cac:PhysicalLocation', address('cac:Address', value.address)),
      el('cac:PartyTaxScheme', [
        el('cbc:RegistrationName', value.legalName),
        identified('cbc:CompanyID', value),
        el('cbc:TaxLevelCode', value.responsibilities.join(';'), { listName: value.taxScheme === '01' || value.taxScheme === 'ZA' ? '48' : '49' }),
        value.address && el('cac:RegistrationAddress', address('cac:RegistrationAddress', value.address).children),
        scheme(taxCode)
      ]),
      el('cac:PartyLegalEntity', [
        el('cbc:RegistrationName', value.legalName), identified('cbc:CompanyID', value),
        prefix && el('cac:CorporateRegistrationScheme', el('cbc:ID', prefix))
      ]),
      (value.phone || value.email) && el('cac:Contact', [value.phone && el('cbc:Telephone', value.phone), value.email && el('cbc:ElectronicMail', value.email)])
    ])
  ])
}
const UNIT = (line: FiscalLine): string => line.tax?.kind === 'PER_UNIT' ? '94' : 'NIU'
const subtotal = (tax: FiscalTaxTotal): XmlNode => tax.kind === 'PER_UNIT'
  ? el('cac:TaxSubtotal', [
    amount('cbc:TaxAmount', tax.amount), el('cbc:BaseUnitMeasure', `${tax.units}.00`, { unitCode: '94' }), amount('cbc:PerUnitAmount', tax.perUnit!),
    el('cac:TaxCategory', scheme(tax.scheme))
  ])
  : el('cac:TaxSubtotal', [
    amount('cbc:TaxableAmount', tax.base), amount('cbc:TaxAmount', tax.amount),
    el('cac:TaxCategory', [el('cbc:Percent', percent(tax.rate)), scheme(tax.scheme)])
  ])
/** Un TaxTotal por tributo con un subtotal por tarifa. */
const taxTotals = (taxes: readonly FiscalTaxTotal[]): XmlNode[] => [...new Set(taxes.map(tax => tax.scheme))].map(code => {
  const rows = taxes.filter(tax => tax.scheme === code)

  return el('cac:TaxTotal', [amount('cbc:TaxAmount', String(rows.reduce((total, row) => total + big(row.amount), 0n))), ...rows.map(subtotal)])
})
/** Precio unitario sin impuesto con seis decimales: máximo que admite PriceAmount. */
const unitPrice = (line: FiscalLine): string => {
  const micros = divHalfUp(big(line.gross) * 10_000n, BigInt(line.quantity))

  return `${micros / 1_000_000n}.${String(micros % 1_000_000n).padStart(6, '0')}`
}
const factor = (part: string, whole: string): string => {
  const hundredths = big(whole) === 0n ? 0n : divHalfUp(big(part) * 10_000n, big(whole))
  const capped = hundredths > 10_000n ? 10_000n : hundredths

  return `${capped / 100n}.${String(capped % 100n).padStart(2, '0')}`
}
const itemLine = (line: FiscalLine, index: number, doc: FiscalDocument, issueDate: string): XmlNode => {
  const credit = isAdjustment(doc.type)
  const unit = { unitCode: UNIT(line) }
  const discount = big(line.discount) > 0n && el('cac:AllowanceCharge', [
    el('cbc:ID', '1'), el('cbc:ChargeIndicator', 'false'), el('cbc:AllowanceChargeReasonCode', '00'), el('cbc:AllowanceChargeReason', 'Descuento'),
    el('cbc:MultiplierFactorNumeric', factor(line.discount, line.gross)), amount('cbc:Amount', line.discount), amount('cbc:BaseAmount', line.gross)
  ])
  const taxes = line.tax ? taxTotals([{ ...line.tax, units: line.quantity }]) : []
  const free = line.free && big(line.net) === 0n

  return el(credit ? 'cac:CreditNoteLine' : 'cac:InvoiceLine', [
    el('cbc:ID', String(index + 1)),
    el(credit ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity', `${line.quantity}.000000`, unit),
    amount('cbc:LineExtensionAmount', line.net),
    el('cbc:FreeOfChargeIndicator', String(free)),
    doc.type === 'SUPPORT' && el('cac:InvoicePeriod', [el('cbc:StartDate', issueDate), el('cbc:DescriptionCode', '1'), el('cbc:Description', 'Por operación')]),
    free && line.referencePrice && el('cac:PricingReference', el('cac:AlternativeConditionPrice', [amount('cbc:PriceAmount', line.referencePrice), el('cbc:PriceTypeCode', '01'), el('cbc:PriceType', 'Valor comercial')])),
    ...(credit ? [...taxes, discount] : [discount, ...taxes]),
    el('cac:Item', [
      el('cbc:Description', line.description),
      el('cac:SellersItemIdentification', el('cbc:ID', line.code)),
      el('cac:StandardItemIdentification', el('cbc:ID', line.barcode || line.code, { schemeID: '999', schemeName: 'Estándar de adopción del contribuyente' }))
    ]),
    el('cac:Price', [el('cbc:PriceAmount', unitPrice(line), COP), el('cbc:BaseQuantity', '1.000000', unit)])
  ])
}
const pairs = (root: string, group: string, values: Array<[string, string]>): XmlNode => el('ext:UBLExtension', el('ext:ExtensionContent',
  el(root, el(group, values.flatMap(([name, value]) => [el('Name', name), el('Value', value)])))))

/** Comentario UBL → documento sin firma. La firma se inserta después en la extensión vacía que se agrega al final. */
export function ublDocument (doc: FiscalDocument, issuance: FiscalIssuance, software: SoftwareRegistration, code: string): XmlNode {
  const credit = isAdjustment(doc.type)
  const number = fullNumber(issuance)
  const support = doc.type === 'SUPPORT' || doc.type === 'SUPPORT_ADJUSTMENT'
  const { authorization } = issuance
  const typeCode = issuance.contingency ? CONTINGENCY_TYPE_CODE : TYPE_CODE[doc.type]

  if (issuance.contingency && doc.type !== 'INVOICE') throw new Error('Solo la factura tiene contingencia tipo 04')
  const dian = el('sts:DianExtensions', [
    authorization && el('sts:InvoiceControl', [
      el('sts:InvoiceAuthorization', authorization.resolution),
      el('sts:AuthorizationPeriod', [el('cbc:StartDate', authorization.validFrom), el('cbc:EndDate', authorization.validTo)]),
      el('sts:AuthorizedInvoices', [issuance.prefix && el('sts:Prefix', issuance.prefix), el('sts:From', authorization.from), el('sts:To', authorization.to)])
    ]),
    el('sts:InvoiceSource', el('cbc:IdentificationCode', 'CO', {
      listAgencyID: '6', listAgencyName: 'United Nations Economic Commission for Europe', listSchemeURI: 'urn:oasis:names:specification:ubl:codelist:gc:CountryIdentificationCode-2.1'
    })),
    el('sts:SoftwareProvider', [
      el('sts:ProviderID', software.manufacturerId, { ...AGENCY, schemeID: software.manufacturerVerificationDigit, schemeName: '31' }),
      el('sts:SoftwareID', software.id, AGENCY)
    ]),
    el('sts:SoftwareSecurityCode', softwareSecurityCode(software.id, software.pin, number), AGENCY),
    el('sts:AuthorizationProvider', el('sts:AuthorizationProviderID', DIAN_ID, { ...AGENCY, schemeID: '4', schemeName: '31' })),
    el('sts:QRCode', verificationUrl(code, issuance.environment))
  ])
  const seller = party('cac:AccountingSupplierParty', support ? doc.counterparty : doc.issuer, doc, support ? null : issuance.prefix || null)
  const buyer = party('cac:AccountingCustomerParty', support ? doc.issuer : doc.counterparty, doc, null)
  const { totals } = doc
  const charges = doc.charges.map((charge, index) => el('cac:AllowanceCharge', [
    el('cbc:ID', String(index + 1)), el('cbc:ChargeIndicator', 'true'), el('cbc:AllowanceChargeReasonCode', charge.code), el('cbc:AllowanceChargeReason', charge.reason),
    el('cbc:MultiplierFactorNumeric', factor(charge.amount, charge.base)), amount('cbc:Amount', charge.amount), amount('cbc:BaseAmount', charge.base)
  ]))
  const taxInclusive = String(big(totals.lines) + big(totals.taxes))

  return el(credit ? 'CreditNote' : 'Invoice', [
    el('ext:UBLExtensions', [
      el('ext:UBLExtension', el('ext:ExtensionContent', dian)),
      ...(doc.type === 'POS'
        ? [
            pairs('FabricanteSoftware', 'InformacionDelFabricanteDelSoftware', [['NombreApellido', software.manufacturerName], ['RazonSocial', software.manufacturerName], ['NombreSoftware', software.name]]),
            pairs('BeneficiosComprador', 'InformacionBeneficiosComprador', [['Codigo', doc.counterparty.documentNumber], ['NombresApellidos', doc.counterparty.legalName], ['Puntos', '0']]),
            pairs('PuntoVenta', 'InformacionCajaVenta', [
              ['PlacaCaja', doc.pos?.register ?? '1'], ['UbicaciónCaja', doc.pos?.location ?? doc.issuer.address?.line ?? ''], ['Cajero', doc.pos?.cashier ?? 'Cajero'],
              ['TipoCaja', doc.pos?.registerType ?? 'Caja principal'], ['CódigoVenta', doc.source.reference], ['SubTotal', money(totals.lines)]
            ])
          ]
        : [])
    ]),
    el('cbc:UBLVersionID', 'UBL 2.1'), el('cbc:CustomizationID', operationCode(doc.type)), el('cbc:ProfileID', PROFILE[doc.type]),
    el('cbc:ProfileExecutionID', issuance.environment === 'PRODUCTION' ? '1' : '2'), el('cbc:ID', number),
    el('cbc:UUID', code, { schemeID: issuance.environment === 'PRODUCTION' ? '1' : '2', schemeName: CODE_SCHEME[doc.type] }),
    el('cbc:IssueDate', issuance.issueDate), el('cbc:IssueTime', issuance.issueTime),
    !credit && doc.payment.dueDate && el('cbc:DueDate', doc.payment.dueDate),
    el(credit ? 'cbc:CreditNoteTypeCode' : 'cbc:InvoiceTypeCode', typeCode),
    el('cbc:DocumentCurrencyCode', doc.currency), el('cbc:LineCountNumeric', String(doc.lines.length)),
    credit && doc.reference && doc.correction && el('cac:DiscrepancyResponse', [
      el('cbc:ReferenceID', doc.reference.number), el('cbc:ResponseCode', doc.correction.code), el('cbc:Description', doc.correction.description)
    ]),
    credit && doc.reference && el('cac:BillingReference', el('cac:InvoiceDocumentReference', [
      el('cbc:ID', doc.reference.number),
      el('cbc:UUID', doc.reference.code, { schemeName: doc.type === 'CREDIT_NOTE' ? 'CUFE-SHA384' : doc.type === 'POS_ADJUSTMENT' ? 'CUDE-SHA384' : 'CUDS-SHA384' }),
      el('cbc:IssueDate', doc.reference.issueDate), el('cbc:DocumentTypeCode', doc.reference.typeCode)
    ])),
    seller, buyer,
    el('cac:PaymentMeans', [el('cbc:ID', doc.payment.form), el('cbc:PaymentMeansCode', doc.payment.means), el('cbc:PaymentDueDate', doc.payment.dueDate)]),
    ...charges, ...taxTotals(doc.taxes),
    el('cac:LegalMonetaryTotal', [
      amount('cbc:LineExtensionAmount', totals.lines), amount('cbc:TaxExclusiveAmount', totals.taxable), amount('cbc:TaxInclusiveAmount', taxInclusive),
      big(totals.charges) > 0n && amount('cbc:ChargeTotalAmount', totals.charges), amount('cbc:PayableAmount', totals.payable)
    ]),
    ...doc.lines.map((line, index) => itemLine(line, index, doc, issuance.issueDate))
  ], {}, {
    '': `${UBL}${credit ? 'CreditNote-2' : 'Invoice-2'}`, cac: `${UBL}CommonAggregateComponents-2`, cbc: `${UBL}CommonBasicComponents-2`,
    ext: `${UBL}CommonExtensionComponents-2`, sts: 'dian:gov:co:facturaelectronica:Structures-2-1', ds: DS, xades: XADES
  })
}

const withContent = (document: XmlNode, extension: XmlNode): XmlNode => {
  const [extensions, ...rest] = document.children as [XmlNode, ...XmlNode[]]

  return { ...document, children: [{ ...extensions, children: [...extensions.children, extension] }, ...rest] }
}

/** Agrega la extensión de firma. La firma enveloped excluye solo `ds:Signature`: su contenedor vacío sí se firma. */
export const withSignature = (document: XmlNode, sign: (unsigned: XmlNode) => XmlNode): XmlNode =>
  withContent(document, el('ext:UBLExtension', el('ext:ExtensionContent', sign(withContent(document, el('ext:UBLExtension', el('ext:ExtensionContent')))))))
