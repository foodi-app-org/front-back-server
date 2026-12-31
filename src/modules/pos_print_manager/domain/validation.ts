import {
 invalid, PrintCommand, PrintRequest, unsupported
} from './types'
export const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid('Expected object')

  return v as Record<string, unknown>
}
export const string = (v: unknown, name: string, max = 32768): string => {
  if (typeof v !== 'string' || v.length > max) return invalid(`Invalid ${name}`)

  return v
}
export const int = (v: unknown, name: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return invalid(`Invalid ${name}`)

  return v
}
export const choice = <T extends string>(v: unknown, values: readonly T[], name: string): T => {
  if (typeof v !== 'string' || !values.includes(v as T)) return invalid(`Invalid ${name}`)

  return v as T
}
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/gu

/**
 * Control bytes are removed, not rejected: a stray \x0b in a product name must not cost the sale its ticket,
 * and stripping still blocks ESC/POS injection (ESC, GS, FS, DLE never reach the printer from text).
 */
export function safeText(v: unknown, name = 'text', max = 32768): string {
  return string(v, name, max).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(controls, '')
}
const modes = ['MODE_DOUBLE_WIDTH','MODE_DOUBLE_HEIGHT','MODE_EMPHASIZED','MODE_FONT_A','MODE_FONT_B','MODE_UNDERLINE'] as const
const barcodes = ['BARCODE_UPCA','BARCODE_UPCE','BARCODE_JAN13','BARCODE_JAN8','BARCODE_CODE39','BARCODE_ITF','BARCODE_CODABAR','BARCODE_CODE128'] as const

export function validateRequest(raw: unknown, maxCommands: number): PrintRequest {
  const r = object(raw)
  const printer = string(r.printer, 'printer', 256)

  if (!printer.trim() || /[\x00-\x1f\x7f]/.test(printer)) return invalid('Invalid printer')
  if (r.textSpecial !== undefined && typeof r.textSpecial !== 'boolean') return invalid('Invalid textSpecial')
  const key = r.key == null ? undefined : string(r.key, 'key', 1024)
  const out: PrintCommand[] = []
  let count = 0, images = 0, textLength = 0, meaningful = false

  function walk(rawCommands: unknown, depth: number): void {
    if (!Array.isArray(rawCommands) || !rawCommands.length || depth > 8) return invalid('Invalid commands or nesting')
    for (const rawCommand of rawCommands) {
      if (++count > maxCommands) return invalid('Too many commands')
      const c = object(rawCommand); const type = string(c.type, 'command type', 64); let p = c.payload; let e = c.extraData

      switch (type) {
        case 'commands': walk(p, depth + 1); continue
        case 'text': case 'textAsian': p = safeText(p); textLength += (p as string).length; if (textLength > 131072) return invalid('Too much text'); meaningful ||= Boolean(p); break
        case 'justify': p = choice(p, ['justifyLeft','justifyCenter','justifyRight'], 'justify'); break
        case 'setEmphasis': if (typeof p !== 'boolean') return invalid('Invalid emphasis'); break
        case 'selectPrintMode': if (p != null) p = choice(p, modes, 'print mode'); break
        case 'setFontA': case 'setFontB': case 'setFontC': break
        // Legacy server: falsy feed advances one line.
        case 'feed': p = p == null || p === 0 ? 1 : int(p, 'feed', 1, 255); meaningful = true; break
        case 'cut': case 'pulse': meaningful = true; break
        case 'close': break // no-op marker, as in the legacy server
        case 'setBarcodeHeight': p = int(p, 'barcode height', 1, 255); break
        case 'setBarcodeWidth': p = int(p, 'barcode width', 2, 6); break
        case 'barcode': p = safeText(p, 'barcode', 255); e = choice(e ?? 'BARCODE_CODE39', barcodes, 'barcode mode'); meaningful = true; break
        case 'qrCode': {
          const q = object(p); const content = safeText(q.content, 'QR content', 2953)

          if (!content.length || Buffer.byteLength(content) > 2953) return invalid('Invalid QR content length')
          p = { content, size: int(q.size ?? 3, 'QR size', 1, 16), model: choice(q.model ?? 'QR_MODEL_2', ['QR_MODEL_1','QR_MODEL_2','QR_MICRO'], 'QR model') }; meaningful = true; break
        }
        case 'printBase64Image': if (++images > 32) return invalid('Too many images'); p = string(p, 'image', 8 * 1024 * 1024); e = choice(e ?? 'IMG_DEFAULT', ['IMG_DEFAULT','IMG_DOUBLE_WIDTH','IMG_DOUBLE_HEIGHT'], 'image mode'); meaningful = true; break
        default: return unsupported(`Unknown command: ${type}`)
      }
      out.push({ type, payload: p, extraData: e })
    }
  }
  walk(r.payload, 0)
  if (!meaningful) return invalid('Empty print job')

  return { printer, payload: out, textSpecial: r.textSpecial === true, key }
}
