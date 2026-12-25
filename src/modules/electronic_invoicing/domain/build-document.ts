import {
  big, divHalfUp, type FiscalCharge, type FiscalDocument, type FiscalLine, type FiscalLineTax, type FiscalParty, type FiscalReference,
  type FiscalTaxTotal, type Minor, minorOf, scaledRate, sum, type TaxSchemeCode
} from './fiscal-document'
import { taxKey } from './invariants'

/** Línea vendida tal como quedó persistida. El impuesto es el snapshot de la venta: nunca se resuelve de nuevo. */
export interface SoldLineFacts {
  lineId: string
  code: string | null
  barcode: string | null
  name: string
  quantity: number
  unitPrice: string | number
  catalogPrice: string | number
  free: boolean
  extras: Array<{ name: string, quantity: number, unitPrice: string | number }>
  taxCode: string | null
  taxKind: string | null
  taxRate: string | number | null
  taxIncluded: boolean
  taxBase: string | number | null
  taxAmount: string | number | null
  taxAmountPerUnit: string | number | null
  taxFamily: string | null
  taxDianCode: string | null
  taxSource: string | null
}

export interface SaleFacts {
  saleId: string
  reference: string
  createdAtMs: number
  clientId: string | null
  /** Caja y persona que cobró, exigidas en el documento equivalente POS; null si el cobro no pasó por una sesión de caja. */
  till?: { register: string, cashier: string } | null
  taxEngineVersion: number | null
  totalProductsPrice: string | number
  discountAmount: string | number | null
  netTotal: string | number
  tip: string | number
  /** Domicilio que es ingreso del comercio; el recaudado para un tercero no entra en su documento fiscal. */
  ownDelivery: string | number
  thirdPartyDelivery: string | number
  deliveryTaxCode: string | null
  /** Desglose del domicilio propio: residuo entre los impuestos de la venta y los de sus líneas. */
  deliveryTax: { scheme: TaxSchemeCode, rate: string, amount: string } | null
  paymentMeans: string
  lines: SoldLineFacts[]
}

export class FiscalSourceError extends Error {
  constructor (readonly code: string, message: string) { super(message); this.name = 'FiscalSourceError' }
}

const rateText = (value: string | number | null): string => String(value ?? '0').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
const SCHEMES = new Set(['01', '04', '22'])
/** Exento (tarifa 0 con tributo) se informa; excluido y no gravado no llevan TaxTotal. */
const lineTax = (row: SoldLineFacts, net: bigint): FiscalLineTax | null => {
  if (!row.taxKind || !row.taxDianCode) {
    if (minorOf(row.taxAmount ?? 0) !== 0n) throw new FiscalSourceError('TAX_WITHOUT_SCHEME', `«${row.name}» tiene impuesto sin tributo DIAN`)

    return null
  }
  if (!SCHEMES.has(row.taxDianCode)) throw new FiscalSourceError('UNSUPPORTED_SCHEME', `Tributo ${row.taxDianCode} no admitido`)
  const perUnit = row.taxKind === 'PER_UNIT'

  return {
    scheme: row.taxDianCode as TaxSchemeCode,
    kind: perUnit ? 'PER_UNIT' : 'PERCENT',
    rate: perUnit ? '0' : rateText(row.taxRate),
    perUnit: perUnit ? String(minorOf(row.taxAmountPerUnit)) : null,
    base: String(net),
    amount: String(minorOf(row.taxAmount))
  }
}
/** Quita el impuesto incluido de un valor bruto con la misma regla del motor de totales. */
const withoutTax = (gross: bigint, row: SoldLineFacts, tax: FiscalLineTax | null): bigint => {
  if (!tax || !row.taxIncluded) return gross
  if (tax.kind === 'PER_UNIT') return gross - big(tax.amount)

  return divHalfUp(gross * 1_000_000n, 1_000_000n + scaledRate(tax.rate))
}

export const taxTotals = (lines: readonly FiscalLine[]): FiscalTaxTotal[] => {
  const groups = new Map<string, FiscalTaxTotal>()

  for (const { tax, quantity } of lines) {
    if (!tax) continue
    const key = taxKey(tax)
    const row = groups.get(key)

    groups.set(key, {
      scheme: tax.scheme, kind: tax.kind, rate: tax.rate, perUnit: tax.perUnit, units: (row?.units ?? 0) + quantity,
      base: String(big(row?.base ?? '0') + big(tax.base)), amount: String(big(row?.amount ?? '0') + big(tax.amount))
    })
  }

  return [...groups.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([, row]) => row)
}

export const documentTotals = (lines: readonly FiscalLine[], charges: readonly FiscalCharge[]): Pick<FiscalDocument, 'taxes' | 'totals'> => {
  const taxes = taxTotals(lines)
  const net = sum(lines.map(line => line.net))
  const tax = sum(taxes.map(row => row.amount))
  const charged = sum(charges.map(charge => charge.amount))

  return {
    taxes,
    totals: {
      lines: String(net), taxable: String(sum(taxes.filter(row => row.kind === 'PERCENT').map(row => row.base))),
      taxes: String(tax), charges: String(charged), payable: String(net + tax + charged)
    }
  }
}

export const DELIVERY_LINE_ID = 'delivery'

export interface SaleDocumentContext {
  type: 'INVOICE' | 'POS'
  issuer: FiscalParty
  counterparty: FiscalParty
  /** Fecha civil de Colombia de la venta: venta de contado. */
  dueDate: string
  pos?: FiscalDocument['pos']
}

/**
 * Neto de las líneas sin desglose tributario (comercio con impuestos apagados): lo cobrado menos lo que ya explican las
 * líneas con desglose, repartido por su bruto con restos mayores. Es el mismo criterio que usa la devolución.
 */
function untaxedNets (sale: SaleFacts, chargedOf: (row: SoldLineFacts) => bigint): Map<string, bigint> {
  const rows = sale.lines.filter(row => row.taxBase === null).map(row => ({ id: row.lineId, gross: chargedOf(row) }))
  const gross = sum(rows.map(row => String(row.gross)))
  const net = sale.lines.reduce((rest, row) => row.taxBase === null ? rest : rest - minorOf(row.taxBase) - minorOf(row.taxAmount ?? 0), minorOf(sale.netTotal))

  // Sin descuento, o si no cuadra, cada línea queda en su bruto y las invariantes deciden.
  if (gross === 0n || net >= gross || net < 0n) return new Map(rows.map(row => [row.id, row.gross]))
  const shares = rows.map(row => ({ id: row.id, net: row.gross * net / gross, rest: row.gross * net % gross }))
  let pending = net - shares.reduce((total, row) => total + row.net, 0n)

  for (const row of [...shares].sort((a, c) => a.rest === c.rest ? (a.id < c.id ? -1 : 1) : a.rest > c.rest ? -1 : 1)) {
    if (pending === 0n) break
    row.net += 1n
    pending -= 1n
  }

  return new Map(shares.map(row => [row.id, row.net]))
}

/** Snapshot fiscal de una venta: solo reordena lo persistido; cualquier descuadre lo detectan las invariantes. */
export function saleDocument (sale: SaleFacts, context: SaleDocumentContext): FiscalDocument {
  const chargedOf = (row: SoldLineFacts): bigint => (row.free ? 0n : minorOf(row.unitPrice) * BigInt(row.quantity)) + row.extras.reduce((total, extra) => total + minorOf(extra.unitPrice) * BigInt(extra.quantity), 0n)
  const untaxed = untaxedNets(sale, chargedOf)
  const lines = sale.lines.map((row): FiscalLine => {
    const charged = chargedOf(row)
    const untaxedNet = row.taxBase === null ? untaxed.get(row.lineId) ?? charged : minorOf(row.taxBase)
    const tax = lineTax(row, untaxedNet)
    const gross = withoutTax(charged, row, tax)
    const names = [row.name, ...row.extras.map(extra => `${extra.name} x${extra.quantity}`)]

    return {
      sourceLineId: row.lineId, code: row.code?.trim() || row.lineId, barcode: row.barcode?.trim() || null,
      description: names.join(' + ').slice(0, 300), quantity: row.quantity,
      gross: String(gross), discount: String(gross - untaxedNet), net: String(untaxedNet),
      free: row.free, referencePrice: row.free ? String(minorOf(row.catalogPrice)) : null, tax
    }
  })
  const delivery = minorOf(sale.ownDelivery)

  if (delivery > 0n) {
    const amount = sale.deliveryTax ? minorOf(sale.deliveryTax.amount) : 0n
    const net = String(delivery - amount)

    lines.push({
      sourceLineId: DELIVERY_LINE_ID, code: 'DOMICILIO', barcode: null, description: 'Servicio de domicilio', quantity: 1,
      gross: net, discount: '0', net, free: false, referencePrice: null,
      tax: sale.deliveryTax ? { scheme: sale.deliveryTax.scheme, kind: 'PERCENT', rate: rateText(sale.deliveryTax.rate), perUnit: null, base: net, amount: String(amount) } : null
    })
  }
  const tip = minorOf(sale.tip)
  const merchandise = String(sum(lines.map(line => line.net)))
  const charges: FiscalCharge[] = tip > 0n ? [{ code: '03', reason: 'Propina', amount: String(tip), base: merchandise }] : []

  return {
    schemaVersion: 1, type: context.type, source: { kind: 'SALE', id: sale.saleId, reference: sale.reference }, currency: 'COP',
    issuer: context.issuer, counterparty: context.counterparty,
    payment: { form: '1', means: sale.paymentMeans, dueDate: context.dueDate },
    lines, charges, ...documentTotals(lines, charges),
    sourceTotal: String(minorOf(sale.netTotal) + tip + delivery), reference: null, correction: null, pos: context.pos ?? null
  }
}

export interface RefundFacts {
  refundId: string
  reference: string
  amountMinor: Minor
  reason: string
  full: boolean
  items: Array<{ lineId: string, quantity: number, amountMinor: Minor, taxBaseMinor: Minor | null, taxAmountMinor: Minor | null }>
}

/**
 * Nota sobre el documento original: tarifas y descripciones salen de él, los importes del reparto persistido por la
 * devolución. El dinero devuelto no incluye propina ni domicilio (política vigente de devoluciones).
 */
export function refundDocument (original: FiscalDocument, refund: RefundFacts, reference: FiscalReference, dueDate: string): FiscalDocument {
  const type = original.type === 'INVOICE' ? 'CREDIT_NOTE' : original.type === 'POS' ? 'POS_ADJUSTMENT' : null

  if (!type) throw new FiscalSourceError('NOT_ADJUSTABLE', 'El documento original no admite nota por devolución')
  const sold = new Map(original.lines.map(line => [line.sourceLineId, line]))
  const lines = refund.items.filter(item => item.quantity > 0).map((item): FiscalLine => {
    const line = sold.get(item.lineId)

    if (!line) throw new FiscalSourceError('REFUND_LINE', 'La devolución tiene una línea que no está en el documento original')
    const amount = big(item.taxAmountMinor ?? '0')
    const net = item.taxBaseMinor === null ? big(item.amountMinor) : big(item.taxBaseMinor)

    if (line.tax && item.taxBaseMinor === null) throw new FiscalSourceError('REFUND_TAX', 'La devolución no guardó el reparto de base e impuesto')
    if (net + amount !== big(item.amountMinor)) throw new FiscalSourceError('REFUND_SPLIT', 'Base más impuesto no es igual a lo devuelto en la línea')
    if (!line.tax && amount !== 0n) throw new FiscalSourceError('REFUND_TAX', 'La devolución tiene impuesto y la línea original no')

    return {
      ...line, quantity: item.quantity, gross: String(net), discount: '0', net: String(net),
      tax: line.tax ? { ...line.tax, base: String(net), amount: String(amount) } : null
    }
  })

  return {
    ...original, type, source: { kind: 'REFUND', id: refund.refundId, reference: refund.reference },
    payment: { ...original.payment, dueDate }, lines, charges: [], ...documentTotals(lines, []),
    sourceTotal: refund.amountMinor, reference,
    correction: refund.full
      ? { code: '2', description: type === 'CREDIT_NOTE' ? 'Anulación de factura electrónica' : 'Anulación del documento equivalente electrónico' }
      : { code: '1', description: 'Devolución parcial de los bienes y/o no aceptación parcial del servicio' }
  }
}
