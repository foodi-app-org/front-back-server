/**
 * Lectura de un QR de cobro (EMVCo Merchant-Presented Mode: etiqueta de 2 dígitos, longitud de 2, valor). Solo se lee para
 * que el propietario compruebe a quién pertenece: el contenido se guarda y se muestra tal cual, sin agregarle un valor.
 */
export type QrProblem = 'EMPTY' | 'TOO_LONG' | 'DAMAGED' | 'FIXED_AMOUNT' | 'FOREIGN'
export interface QrReading {
  /** null si no es EMVCo: puede ser un código propio del proveedor y se advierte, no se adivina. */
  standard: 'EMVCO' | null
  merchantName: string | null, city: string | null, country: string | null, currency: string | null, amount: string | null, problem: QrProblem | null
}

const MAX_LENGTH = 512
const EMPTY: QrReading = { standard: null, merchantName: null, city: null, country: null, currency: null, amount: null, problem: null }

/** CRC-16/CCITT-FALSE: polinomio 0x1021, inicio 0xFFFF. Se calcula sobre los bytes UTF-8, con la etiqueta y longitud del propio CRC. */
export function crc16 (text: string): string {
  let crc = 0xffff

  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff
  }

  return crc.toString(16).toUpperCase().padStart(4, '0')
}

function fields (text: string): Map<string, string> | null {
  const found = new Map<string, string>()

  for (let at = 0; at < text.length;) {
    const [, tag, size] = /^(\d{2})(\d{2})/.exec(text.slice(at, at + 4)) ?? []
    const value = size === undefined ? '' : text.slice(at + 4, at + 4 + Number(size))

    if (tag === undefined || value.length !== Number(size) || found.has(tag)) return null
    found.set(tag, value)
    at += 4 + value.length
  }

  return found
}

export function readQr (value: string): QrReading {
  if (!value.trim()) return { ...EMPTY, problem: 'EMPTY' }
  if (value.length > MAX_LENGTH) return { ...EMPTY, problem: 'TOO_LONG' }
  // Todo QR EMVCo empieza por el indicador de formato «01».
  if (!value.startsWith('000201')) return EMPTY
  const parsed = fields(value)
  const crc = parsed?.get('63')

  if (!parsed || !crc || [...parsed.keys()].at(-1) !== '63' || crc.toUpperCase() !== crc16(value.slice(0, -4))) return { ...EMPTY, standard: 'EMVCO', problem: 'DAMAGED' }
  const reading: QrReading = {
    standard: 'EMVCO', merchantName: parsed.get('59')?.trim() || null, city: parsed.get('60')?.trim() || null, country: parsed.get('58') ?? null, currency: parsed.get('53') ?? null, amount: parsed.get('54') ?? null, problem: null
  }

  // Un código de un solo cobro (dinámico, «12») o con valor no sirve para todas las ventas.
  if (reading.amount !== null || parsed.get('01') === '12') return { ...reading, problem: 'FIXED_AMOUNT' }
  if ((reading.country !== null && reading.country !== 'CO') || (reading.currency !== null && reading.currency !== '170')) return { ...reading, problem: 'FOREIGN' }

  return reading
}
