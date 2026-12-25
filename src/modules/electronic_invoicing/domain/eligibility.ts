import type { SaleFacts } from './build-document'
import type { FiscalEnvironment, FiscalParty } from './fiscal-document'
import { isFinalConsumer, minorOf } from './fiscal-document'

export interface EligibilityReason { code: string, message: string, rule?: string }
export type Eligibility =
  | { decision: 'ISSUE', type: 'INVOICE' | 'POS', reasons: EligibilityReason[] }
  /** No corresponde documento electrónico: queda registrado el motivo. */
  | { decision: 'SKIP', reasons: EligibilityReason[] }
  /** Corresponde, pero falta algo que debe resolver una persona: no se expide ni se consume consecutivo. */
  | { decision: 'BLOCK', reasons: EligibilityReason[] }

export interface FiscalSettings {
  enabled: boolean
  environment: FiscalEnvironment
  /** Ventas anteriores a la activación no se facturan de forma retroactiva. */
  activatedAtMs: number | null
  defaultDocument: 'INVOICE' | 'POS'
  issuer: FiscalParty | null
  /**
   * Tratamiento de cortesías confirmado por el contador del comercio. UNSET bloquea: el retiro de inventario y las
   * muestras tienen efectos en IVA/INC que este módulo no presume.
   */
  courtesyPolicy: 'UNSET' | 'REFERENCE_PRICE_WITHOUT_TAX'
  softwareId: string | null
  softwareName: string | null
  /** Fabricante del software: NIT y razón social (numeral 3.1, art. 1.5.1.5.1.1 Res. 000227/2025). */
  manufacturerId: string | null
  manufacturerName: string | null
  testSetId: string | null
  /** Desde cuándo se envía por correo lo que valida la DIAN; null = solo a mano. */
  emailSinceMs?: number | null
}

/** UVT por año gravable (resoluciones de la DIAN). Un año sin dato usa el último conocido: menor, nunca más permisivo. */
const UVT_MINOR: ReadonlyArray<readonly [year: number, minor: bigint]> = [[2025, 4_979_900n], [2026, 5_237_400n]]

export const uvtMinor = (year: number): bigint => [...UVT_MINOR].reverse().find(([from]) => from <= year)?.[1] ?? UVT_MINOR[0][1]

/** Valor de la venta sin impuestos ni propina, con el domicilio propio. */
const beforeTaxes = (sale: SaleFacts): bigint =>
  minorOf(sale.netTotal) + minorOf(sale.ownDelivery) - minorOf(sale.deliveryTax?.amount ?? 0) - sale.lines.reduce((total, line) => total + minorOf(line.taxAmount ?? 0), 0n)

/** Decide, con motivo verificable, qué documento corresponde a una venta. Función pura. Si la obligación existe la decide la intención, no los ajustes de hoy. */
export function saleEligibility (sale: SaleFacts, settings: FiscalSettings, customer: FiscalParty | null, vatResponsible: boolean): Eligibility {
  const blocks: EligibilityReason[] = []
  const block = (code: string, message: string, rule?: string): void => { blocks.push({ code, message, ...(rule ? { rule } : {}) }) }

  if (!settings.issuer) block('ISSUER_INCOMPLETE', 'Completa los datos fiscales del comercio', 'Art. 617 ET')
  if (!settings.softwareId || !settings.manufacturerId || !settings.manufacturerName || !settings.softwareName) block('SOFTWARE_INCOMPLETE', 'Falta el registro del software ante la DIAN', 'Art. 1.5.1.5.1.1 Res. 000227/2025')
  if (vatResponsible && !sale.taxEngineVersion) block('NO_TAX_BREAKDOWN', 'La venta no guardó el desglose de impuestos y el comercio es responsable de IVA')
  const unclassified = sale.lines.filter(line => line.taxSource === 'UNCLASSIFIED')

  if (unclassified.length) block('UNCLASSIFIED_TAX', `Productos sin clasificación tributaria: ${unclassified.slice(0, 5).map(line => line.name).join(', ')}`)
  if (settings.courtesyPolicy !== 'REFERENCE_PRICE_WITHOUT_TAX' && sale.lines.some(line => line.free)) block('COURTESY_POLICY', 'Falta definir con el contador el tratamiento fiscal de las cortesías')
  if (minorOf(sale.netTotal) <= 0n) block('ZERO_TOTAL', 'La venta no tiene valor a cobrar: requiere revisión')
  const requested = customer && !isFinalConsumer(customer)
  /** El documento equivalente POS identifica a «Consumidor final»; quien se identifica recibe factura de venta. */
  const year = new Date(sale.createdAtMs - 5 * 3_600_000).getUTCFullYear()
  const overLimit = !requested && settings.defaultDocument === 'POS' && beforeTaxes(sale) > 5n * uvtMinor(year)
  const type = requested || overLimit ? 'INVOICE' : settings.defaultDocument

  if (type === 'INVOICE' && requested && !customer.email) block('CUSTOMER_EMAIL', 'El cliente necesita correo para recibir la factura', 'Art. 1.5.1.5.5.1 Res. 000227/2025')
  if (blocks.length) return { decision: 'BLOCK', reasons: blocks }

  return {
    decision: 'ISSUE', type,
    reasons: [requested
      ? { code: 'CUSTOMER_IDENTIFIED', message: 'El cliente se identificó: factura electrónica de venta', rule: 'Arts. 616-1 y 617 ET' }
      : overLimit ? { code: 'OVER_POS_LIMIT', message: 'La venta supera 5 UVT sin impuestos: factura electrónica a consumidor final', rule: 'Art. 616-1 par. 2 ET' }
        : { code: 'DEFAULT_DOCUMENT', message: type === 'POS' ? 'Documento equivalente electrónico POS' : 'Factura electrónica a consumidor final' }]
  }
}
