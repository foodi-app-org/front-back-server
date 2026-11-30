/**
 * Receipt options saved by the owner (Configuración general › Recibos e
 * impresión, scope STORE, component StoreSettings) applied to the thermal
 * ticket. Pure: no I/O.
 */
export type ReceiptPaperSize = '58' | '80' | 'letter'

export interface ReceiptSettings {
  paperSize: ReceiptPaperSize
  showLogo: boolean
  copies: number
  header: string
  footer: string
}

export const RECEIPT_SETTINGS_COMPONENT = 'StoreSettings'

export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  paperSize: '80',
  showLogo: true,
  copies: 1,
  header: '',
  footer: '¡Gracias por tu compra!'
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

  return {
    paperSize: paper === '58' || paper === '80' || paper === 'letter' ? paper : DEFAULT_RECEIPT_SETTINGS.paperSize,
    showLogo: typeof showLogo === 'boolean' ? showLogo : DEFAULT_RECEIPT_SETTINGS.showLogo,
    copies: Number.isInteger(copies) ? Math.min(Math.max(copies, 1), MAX_RECEIPT_COPIES) : DEFAULT_RECEIPT_SETTINGS.copies,
    header: asText(stored.get('receiptHeader'), DEFAULT_RECEIPT_SETTINGS.header).trim(),
    footer: asText(stored.get('receiptFooter'), DEFAULT_RECEIPT_SETTINGS.footer).trim()
  }
}

/** Word-wraps free text to the paper width (keeps the owner's line breaks). */
export const wrapReceiptText = (text: string, width: number): string[] => {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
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
