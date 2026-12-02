/**
 * Receipt options saved by the owner (Configuración general › Recibos e
 * impresión, scope STORE, component StoreSettings) applied to the thermal
 * ticket. Pure: no I/O.
 */
export type ReceiptPaperSize = '58' | '80' | 'letter'

export interface ReceiptRegionalSettings {
  numberFormat: 'es-CO' | 'en-US'
  dateFormat: 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD'
  timezone: string
}

export interface ReceiptAppearance {
  density: 'compact' | 'spaced'
  divider: 'dash' | 'dot'
  showClient: boolean
  showUnitPrice: boolean
  showQr: boolean
}

export interface ReceiptSettings extends ReceiptRegionalSettings, ReceiptAppearance {
  paperSize: ReceiptPaperSize
  showLogo: boolean
  copies: number
  header: string
  footer: string
  /** Store currency (Configuración › Regional); formats ticket amounts. */
  currency: string
}

export const RECEIPT_SETTINGS_COMPONENT = 'StoreSettings'

export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  paperSize: '80',
  showLogo: true,
  copies: 1,
  header: '',
  footer: '¡Gracias por tu compra!',
  currency: 'COP',
  numberFormat: 'es-CO',
  dateFormat: 'DD/MM/YYYY',
  timezone: 'America/Bogota',
  density: 'spaced',
  divider: 'dash',
  showClient: true,
  showUnitPrice: true,
  showQr: true
}

export const MAX_RECEIPT_COPIES = 5
const MAX_TEXT = 200

/** Printable characters per line (ESC/POS font A). */
export const receiptLineWidth = (paper: ReceiptPaperSize): number => (paper === '58' ? 32 : 48)

const asText = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT) : fallback

/** Stored rows → effective settings (unknown or invalid values fall back). */
export const normalizeReceiptSettings = (rows: ReadonlyArray<{ key: string, value: unknown }>): ReceiptSettings => {
  const stored = new Map(rows.map(row => [row.key, row.value]))
  const paper = stored.get('receiptPaperSize')
  const copies = Number(stored.get('receiptCopies'))
  const showLogo = stored.get('receiptShowLogo')
  const numberFormat = stored.get('numberFormat')
  const dateFormat = stored.get('dateFormat')
  const timezone = stored.get('timezone')
  const enabled = (key: string): boolean => stored.get(key) !== false

  return {
    paperSize: paper === '58' || paper === '80' || paper === 'letter' ? paper : DEFAULT_RECEIPT_SETTINGS.paperSize,
    showLogo: typeof showLogo === 'boolean' ? showLogo : DEFAULT_RECEIPT_SETTINGS.showLogo,
    copies: Number.isInteger(copies) ? Math.min(Math.max(copies, 1), MAX_RECEIPT_COPIES) : DEFAULT_RECEIPT_SETTINGS.copies,
    header: asText(stored.get('receiptHeader'), DEFAULT_RECEIPT_SETTINGS.header).trim(),
    footer: asText(stored.get('receiptFooter'), DEFAULT_RECEIPT_SETTINGS.footer).trim(),
    currency: typeof stored.get('currency') === 'string' && /^[A-Z]{3}$/.test(String(stored.get('currency'))) ? String(stored.get('currency')) : DEFAULT_RECEIPT_SETTINGS.currency,
    numberFormat: numberFormat === 'en-US' ? numberFormat : DEFAULT_RECEIPT_SETTINGS.numberFormat,
    dateFormat: dateFormat === 'MM/DD/YYYY' || dateFormat === 'YYYY-MM-DD' ? dateFormat : DEFAULT_RECEIPT_SETTINGS.dateFormat,
    timezone: typeof timezone === 'string' && timezone.trim() ? timezone : DEFAULT_RECEIPT_SETTINGS.timezone,
    density: stored.get('receiptDensity') === 'compact' ? 'compact' : DEFAULT_RECEIPT_SETTINGS.density,
    divider: stored.get('receiptDivider') === 'dot' ? 'dot' : DEFAULT_RECEIPT_SETTINGS.divider,
    showClient: enabled('receiptShowClient'),
    showUnitPrice: enabled('receiptShowUnitPrice'),
    showQr: enabled('receiptShowQr')
  }
}

/** Word-wraps free text to the paper width (keeps the owner's line breaks). */
export const wrapReceiptText = (text: string, width: number): string[] => {
  const lines: string[] = []
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      if (paragraph.length === 0 && lines.length > 0) lines.push('')
      continue
    }
    let current = ''
    for (const word of words) {
      const chunks = word.length > width ? word.match(new RegExp(`.{1,${width}}`, 'g')) ?? [word] : [word]
      for (const chunk of chunks) {
        if (!current) current = chunk
        else if (current.length + 1 + chunk.length <= width) current = `${current} ${chunk}`
        else { lines.push(current); current = chunk }
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

/**
 * R2.09 (UX-9): leyenda provisional de todo ticket, recibo o PDF hasta que exista el documento
 * equivalente electrónico (DEE). El texto final lo revisa el contador.
 */
export const NON_FISCAL_RECEIPT_LEGEND = 'Documento no fiscal — no reemplaza la factura electrónica / documento equivalente POS'

/**
 * Finds the minimum-cost word breaks for a product name. The first line may
 * reserve space for the price. Squared unused space favours even breaks, and
 * the per-line cost avoids making the ticket longer just to even out lines.
 */
export function wrapProductName(text: string, firstWidth: number, width: number): string[] {
  if (!text) return []
  const words = text.split(' ')
  if (words.some(word => word.length > width)) return []
  const costs = Array<number>(words.length + 1).fill(0)
  const breaks = Array<number>(words.length)
  const lineCost = width * width

  for (let start = words.length - 1; start >= 0; start--) {
    const capacity = start === 0 ? firstWidth : width
    let length = -1
    let best = Infinity
    for (let end = start; end < words.length; end++) {
      length += words[end].length + 1
      if (length > capacity) break
      const unused = end === words.length - 1 ? 0 : capacity - length
      const cost = lineCost + unused * unused + costs[end + 1]
      if (cost <= best) {
        best = cost
        breaks[start] = end + 1
      }
    }
    costs[start] = best
  }

  if (!breaks[0]) return []
  const lines: string[] = []
  for (let start = 0; start < words.length; start = breaks[start]) {
    lines.push(words.slice(start, breaks[start]).join(' '))
  }
  return lines
}
