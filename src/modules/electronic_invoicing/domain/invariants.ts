import {
  big, divHalfUp, type FiscalDocument, type FiscalLine, type FiscalTaxTotal, isAdjustment, isFinalConsumer, scaledRate, sum
} from './fiscal-document'

export interface Violation { code: string, message: string, path?: string }

const abs = (value: bigint): bigint => value < 0n ? -value : value

export const taxKey = (tax: Pick<FiscalTaxTotal, 'scheme' | 'kind' | 'rate' | 'perUnit'>): string =>
  `${tax.scheme}|${tax.kind}|${scaledRate(tax.rate)}|${tax.perUnit ?? ''}`

const lineViolations = (line: FiscalLine, index: number, tolerance: bigint): Violation[] => {
  const out: Violation[] = []
  const path = `lines[${index}]`
  const fail = (code: string, message: string): void => { out.push({ code, message, path }) }

  if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) fail('LINE_QUANTITY', 'La cantidad debe ser un entero positivo')
  if (!line.description.trim() || !line.code.trim()) fail('LINE_DESCRIPTION', 'Falta la descripción o el código del producto')
  if (big(line.discount) < 0n || big(line.net) < 0n || big(line.gross) < 0n) fail('LINE_NEGATIVE', 'La línea tiene importes negativos')
  if (big(line.gross) - big(line.discount) !== big(line.net)) fail('LINE_NET', 'Valor bruto menos descuento no es igual al valor de la línea')
  if (line.free && big(line.net) === 0n && !(line.referencePrice && big(line.referencePrice) > 0n)) fail('LINE_REFERENCE_PRICE', 'La cortesía no tiene precio comercial de referencia')
  if (!line.tax) return out
  const { tax } = line

  if (big(tax.base) !== big(line.net)) fail('LINE_TAX_BASE', 'La base del impuesto no es el valor de la línea')
  if (tax.kind === 'PER_UNIT') {
    if (tax.perUnit === null || big(tax.perUnit) * BigInt(line.quantity) !== big(tax.amount)) fail('LINE_TAX_AMOUNT', 'El impuesto por unidad no corresponde a la cantidad')
  } else {
    // Con impuesto incluido la base se redondea y el impuesto es el resto: hasta un centavo. En una devolución
    // parcial ambos salen de restar acumulados redondeados: hasta dos.
    const expected = divHalfUp(big(tax.base) * scaledRate(tax.rate), 1_000_000n)

    if (abs(expected - big(tax.amount)) > tolerance) fail('LINE_TAX_AMOUNT', 'El impuesto no corresponde a la base y la tarifa')
  }

  return out
}

/**
 * Condiciones que impiden expedir. Se evalúan antes de tomar un consecutivo: un documento inconsistente nunca
 * lo consume. No corrige ni redondea nada: solo contrasta el snapshot consigo mismo y con el total de la operación.
 */
export function fiscalViolations (doc: FiscalDocument): Violation[] {
  const out: Violation[] = []
  const fail = (code: string, message: string): void => { out.push({ code, message }) }

  if (!doc.lines.length) fail('NO_LINES', 'El documento no tiene líneas')
  if (doc.lines.length > 1500) fail('TOO_MANY_LINES', 'El documento supera el máximo de líneas')
  if (new Set(doc.lines.map(line => line.sourceLineId)).size !== doc.lines.length) fail('DUPLICATE_LINE', 'Hay líneas repetidas')
  const tolerance = isAdjustment(doc.type) ? 2n : 1n

  doc.lines.forEach((line, index) => out.push(...lineViolations(line, index, tolerance)))

  const grouped = new Map<string, { base: bigint, amount: bigint, units: number }>()

  for (const line of doc.lines) {
    if (!line.tax) continue
    const key = taxKey(line.tax)
    const row = grouped.get(key) ?? { base: 0n, amount: 0n, units: 0 }

    grouped.set(key, { base: row.base + big(line.tax.base), amount: row.amount + big(line.tax.amount), units: row.units + line.quantity })
  }
  if (new Set(doc.taxes.map(taxKey)).size !== doc.taxes.length || doc.taxes.length !== grouped.size) fail('TAX_GROUPS', 'Los impuestos del encabezado no corresponden a los de las líneas')
  for (const tax of doc.taxes) {
    const row = grouped.get(taxKey(tax))

    if (!row || row.base !== big(tax.base) || row.amount !== big(tax.amount) || row.units !== tax.units) fail('TAX_TOTAL', `El total del tributo ${tax.scheme} no es la suma de sus líneas`)
  }

  const { totals } = doc
  const lines = sum(doc.lines.map(line => line.net))
  const taxes = sum(doc.taxes.map(tax => tax.amount))
  const charges = sum(doc.charges.map(charge => charge.amount))

  if (doc.charges.some(charge => big(charge.amount) <= 0n)) fail('CHARGE_AMOUNT', 'Hay un cargo sin valor positivo')
  if (big(totals.lines) !== lines) fail('TOTAL_LINES', 'El subtotal no es la suma de las líneas')
  if (big(totals.taxable) !== sum(doc.taxes.filter(tax => tax.kind === 'PERCENT').map(tax => tax.base))) fail('TOTAL_TAXABLE', 'La base gravable no es la suma de las bases')
  if (big(totals.taxes) !== taxes) fail('TOTAL_TAXES', 'El total de impuestos no es la suma de los tributos')
  if (big(totals.charges) !== charges) fail('TOTAL_CHARGES', 'El total de cargos no es la suma de los cargos')
  if (big(totals.payable) !== lines + taxes + charges) fail('TOTAL_PAYABLE', 'El total no es subtotal más impuestos más cargos')
  if (big(totals.payable) !== big(doc.sourceTotal)) fail('SOURCE_TOTAL', 'El total fiscal no es igual al total de la operación registrada')

  if (doc.issuer.documentCode !== '31' || !doc.issuer.verificationDigit) fail('ISSUER_NIT', 'El emisor necesita NIT con dígito de verificación')
  if (!doc.issuer.address || !/^\d{5}$/.test(doc.issuer.address.municipalityCode)) fail('ISSUER_ADDRESS', 'Falta la dirección fiscal del emisor con municipio')
  if (!doc.issuer.responsibilities.length) fail('ISSUER_RESPONSIBILITIES', 'Faltan las responsabilidades fiscales del emisor')
  if (!doc.counterparty.legalName.trim() || !/^[A-Za-z0-9]{3,20}$/.test(doc.counterparty.documentNumber)) fail('COUNTERPARTY', 'La identificación de la contraparte está incompleta')
  if (doc.counterparty.documentCode === '31' && !doc.counterparty.verificationDigit) fail('COUNTERPARTY_NIT', 'Falta el dígito de verificación de la contraparte')
  if ((doc.type === 'SUPPORT' || doc.type === 'SUPPORT_ADJUSTMENT') && (isFinalConsumer(doc.counterparty) || !doc.counterparty.address)) fail('SUPPORT_SELLER', 'El documento soporte exige identificar al vendedor con su dirección')
  if (doc.payment.form === '2' && !doc.payment.dueDate) fail('PAYMENT_DUE', 'Una operación a crédito exige fecha de vencimiento')
  if (isAdjustment(doc.type)) {
    if (!doc.reference) fail('REFERENCE', 'La nota necesita el documento que ajusta')
    if (!doc.correction) fail('CORRECTION', 'La nota necesita el concepto de corrección')
  }

  return out
}

/** Una nota no puede devolver más unidades, base ni impuesto de los que quedan en el documento original. */
export function adjustmentViolations (original: FiscalDocument, previous: readonly FiscalDocument[], next: FiscalDocument): Violation[] {
  const left = new Map(original.lines.map(line => [line.sourceLineId, { quantity: line.quantity, net: big(line.net), tax: big(line.tax?.amount ?? '0') }]))
  const out: Violation[] = []

  for (const note of [...previous, next]) {
    for (const line of note.lines) {
      const row = left.get(line.sourceLineId)

      if (!row) { out.push({ code: 'ADJUSTMENT_LINE', message: 'La nota incluye una línea que no está en el documento original' }); continue }
      row.quantity -= line.quantity
      row.net -= big(line.net)
      row.tax -= big(line.tax?.amount ?? '0')
      if (row.quantity < 0 || row.net < 0n || row.tax < 0n) out.push({ code: 'ADJUSTMENT_EXCEEDS', message: 'Las notas superan lo facturado en el documento original' })
    }
  }

  return out
}
