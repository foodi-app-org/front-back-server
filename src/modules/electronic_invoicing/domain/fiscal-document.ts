/**
 * Documento fiscal canónico: lo que se congela al originarse la operación y de lo que se derivan XML, firma,
 * representación gráfica y reportes. No calcula impuestos: transporta base e impuesto ya persistidos por la venta
 * (motor exact-cart-totals). Los importes son centavos en texto (`Minor`), aptos para JSON sin pérdida.
 */
export type Minor = string

export const DOCUMENT_TYPES = ['INVOICE', 'POS', 'CREDIT_NOTE', 'POS_ADJUSTMENT', 'SUPPORT', 'SUPPORT_ADJUSTMENT'] as const
export type FiscalDocumentType = typeof DOCUMENT_TYPES[number]

/** Código de tipo (tabla 13.1.3 FE 1.9, DEE 1.0 y DS 1.1). */
export const TYPE_CODE: Readonly<Record<FiscalDocumentType, string>> = {
  INVOICE: '01', POS: '20', CREDIT_NOTE: '91', POS_ADJUSTMENT: '94', SUPPORT: '05', SUPPORT_ADJUSTMENT: '95'
}
export const CONTINGENCY_TYPE_CODE = '04'

/** Tipos cuya numeración autoriza la DIAN. Las notas llevan consecutivo interno del emisor. */
export const usesAuthorizedRange = (type: FiscalDocumentType): boolean => type === 'INVOICE' || type === 'POS' || type === 'SUPPORT'
export const isAdjustment = (type: FiscalDocumentType): boolean => type === 'CREDIT_NOTE' || type === 'POS_ADJUSTMENT' || type === 'SUPPORT_ADJUSTMENT'
export const adjustmentOf = (type: FiscalDocumentType): FiscalDocumentType | null =>
  type === 'INVOICE' ? 'CREDIT_NOTE' : type === 'POS' ? 'POS_ADJUSTMENT' : type === 'SUPPORT' ? 'SUPPORT_ADJUSTMENT' : null

export type FiscalEnvironment = 'TEST' | 'PRODUCTION'
/** ProfileExecutionID / UUID@schemeID: 1 producción, 2 pruebas. */
export const ENVIRONMENT_CODE: Readonly<Record<FiscalEnvironment, '1' | '2'>> = { PRODUCTION: '1', TEST: '2' }

export interface FiscalAddress {
  /** DIVIPOLA de 5 dígitos. */
  municipalityCode: string
  municipality: string
  department: string
  postalCode?: string | null
  line: string
}

export interface FiscalParty {
  person: 'JURIDICA' | 'NATURAL'
  /** Tabla 13.2.1: 31 NIT, 13 CC, 22 CE… */
  documentCode: string
  documentNumber: string
  verificationDigit?: string | null
  legalName: string
  tradeName?: string | null
  /** Tabla 13.2.6.1: O-13, O-15, O-23, O-47, R-99-PN. */
  responsibilities: string[]
  /** Tabla 13.2.6.2: 01 IVA, 04 INC, ZA IVA e INC, ZZ no aplica. */
  taxScheme: '01' | '04' | 'ZA' | 'ZZ'
  address?: FiscalAddress | null
  economicActivity?: string | null
  email?: string | null
  phone?: string | null
}

export const FINAL_CONSUMER_ID = '222222222222'
export const finalConsumer = (): FiscalParty => ({
  person: 'NATURAL', documentCode: '13', documentNumber: FINAL_CONSUMER_ID, legalName: 'Consumidor Final',
  responsibilities: ['R-99-PN'], taxScheme: 'ZZ'
})
export const isFinalConsumer = (party: FiscalParty): boolean => party.documentNumber === FINAL_CONSUMER_ID

export type TaxSchemeCode = '01' | '04' | '22'
export const TAX_SCHEME_NAME: Readonly<Record<string, string>> = {
  '01': 'IVA', '04': 'INC', 22: 'INC Bolsas', ZA: 'IVA e INC', ZZ: 'No aplica'
}

export interface FiscalLineTax {
  scheme: TaxSchemeCode
  kind: 'PERCENT' | 'PER_UNIT'
  /** Porcentaje decimal en texto ("19", "8"); "0" en exentos y por unidad. */
  rate: string
  perUnit: Minor | null
  base: Minor
  amount: Minor
}

export interface FiscalLine {
  /** Identificador estable de la línea vendida o comprada (para notas y trazabilidad). */
  sourceLineId: string
  code: string
  barcode?: string | null
  description: string
  quantity: number
  /** Valor sin impuesto antes del descuento. */
  gross: Minor
  /** Descuento sin impuesto asignado a la línea. */
  discount: Minor
  /** gross − discount: base persistida por la venta (LineExtensionAmount). */
  net: Minor
  free: boolean
  /** Precio comercial de referencia de lo entregado sin cobro. */
  referencePrice?: Minor | null
  tax: FiscalLineTax | null
}

export interface FiscalTaxTotal { scheme: TaxSchemeCode, kind: 'PERCENT' | 'PER_UNIT', rate: string, perUnit: Minor | null, units: number, base: Minor, amount: Minor }
export interface FiscalCharge { code: '02' | '03', reason: string, amount: Minor, base: Minor }

export interface FiscalTotals {
  /** Σ net de las líneas. */
  lines: Minor
  /** Σ bases de las líneas con tributo porcentual. */
  taxable: Minor
  taxes: Minor
  charges: Minor
  payable: Minor
}

export interface FiscalReference { documentId: string, number: string, code: string, issueDate: string, typeCode: string }

export interface FiscalDocument {
  schemaVersion: 1
  type: FiscalDocumentType
  source: { kind: 'SALE' | 'REFUND' | 'PURCHASE' | 'PURCHASE_RETURN', id: string, reference: string }
  currency: 'COP'
  issuer: FiscalParty
  /** Adquirente o, en documento soporte, vendedor no obligado a facturar. */
  counterparty: FiscalParty
  payment: { form: '1' | '2', means: string, dueDate: string }
  lines: FiscalLine[]
  charges: FiscalCharge[]
  taxes: FiscalTaxTotal[]
  totals: FiscalTotals
  /** Total del documento comercial persistido que este documento debe igualar. */
  sourceTotal: Minor
  reference?: FiscalReference | null
  correction?: { code: string, description: string } | null
  pos?: { register: string, location: string, cashier: string, registerType: string } | null
}

/** Datos que solo existen al expedir: consecutivo, momento y ambiente. */
export interface FiscalIssuance {
  prefix: string
  number: string
  issueDate: string
  /** HH:mm:ss-05:00 */
  issueTime: string
  environment: FiscalEnvironment
  authorization: { resolution: string, validFrom: string, validTo: string, from: string, to: string } | null
  contingency?: boolean
  /** Programa con el que se expidió: la representación gráfica debe nombrarlo (Res. 000227/2025, art. 1.5.1.3.2.4 num. 10). */
  software?: { name: string, manufacturer: string, manufacturerId: string }
}
export const fullNumber = (issuance: Pick<FiscalIssuance, 'prefix' | 'number'>): string => `${issuance.prefix}${issuance.number}`

const MINOR = /^(0|-?[1-9]\d*)$/

export const big = (value: Minor): bigint => {
  if (typeof value !== 'string' || !MINOR.test(value)) throw new Error('Importe fiscal inválido: se esperan centavos enteros en texto')

  return BigInt(value)
}

/** Centavos → "1234.56" (punto decimal, sin separadores): formato de XML, CUFE y CUDE. */
export const money = (value: Minor): string => {
  const minor = big(value)
  const sign = minor < 0n ? '-' : ''
  const abs = minor < 0n ? -minor : minor

  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`
}

/** Decimal persistido (hasta 2 decimales) → centavos; no redondea: una fracción mayor es un error de origen. */
export const minorOf = (value: string | number | bigint | null | undefined): bigint => {
  const text = String(value ?? '').trim()
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text)

  if (!match) throw new Error('Importe persistido inválido')
  const fraction = (match[3] ?? '').replace(/0+$/, '')

  if (fraction.length > 2) throw new Error('Importe persistido con más de dos decimales')
  const minor = BigInt(match[2]) * 100n + BigInt(fraction.padEnd(2, '0') || '0')

  return match[1] ? -minor : minor
}

export const sum = (values: Iterable<Minor>): bigint => {
  let total = 0n

  for (const value of values) total += big(value)

  return total
}

/** Tarifa con 4 decimales implícitos: "19" → 190000n. */
export const scaledRate = (rate: string): bigint => {
  const match = /^(\d{1,3})(?:\.(\d{1,4})0*)?$/.exec(rate)

  if (!match) throw new Error('Tarifa inválida')

  return BigInt(match[1]) * 10_000n + BigInt((match[2] ?? '').padEnd(4, '0'))
}
export const divHalfUp = (numerator: bigint, denominator: bigint): bigint => (numerator * 2n + denominator) / (denominator * 2n)
