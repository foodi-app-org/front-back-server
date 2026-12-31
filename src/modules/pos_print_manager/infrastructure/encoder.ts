import {
 invalid, PrintCommand, PrinterProfile, PrintError, PrintRequest, Protocol, unsupported
} from '../domain/types'
import { encodeText } from './codepages'
import {
 decodeBase64Image, ImageMode, imageToMono, loadSharp, qrToMono, rasterize, svgToMono
} from './images'

const ESC = 27, GS = 29, FS = 28
const bytes = (...v: number[]): Buffer => Buffer.from(v)
const qrFn = (fn: number, ...data: number[]): Buffer => bytes(GS, 40, 107, (data.length + 2) & 255, (data.length + 2) >> 8, 49, fn, ...data)

/** Per-job state; a new context per job keeps styles isolated between tickets. */
export interface EncodeContext {
  readonly profile: PrinterProfile
  readonly request: PrintRequest
  push(b: Buffer): void
  /** ESC ! bits currently active (font B=1, bold=8, double height=16, double width=32, underline=128). */
  mode: number
  bold: boolean
  /** Text that needs raster rendering, flushed as complete lines. */
  pendingUnicode: string
}
export interface CommandHandler {
  /** false for pure state changes; the legacy auto-cut looks at the last physical command. */
  physical: boolean
  encode(ctx: EncodeContext, command: PrintCommand): void | Promise<void>
}

const modes: Record<string, number> = { MODE_FONT_A: 0, MODE_FONT_B: 1, MODE_EMPHASIZED: 8, MODE_DOUBLE_HEIGHT: 16, MODE_DOUBLE_WIDTH: 32, MODE_UNDERLINE: 128 }
const justify: Record<string, number> = { justifyLeft: 0, justifyCenter: 1, justifyRight: 2 }

async function unicodeLine(ctx: EncodeContext, text: string): Promise<Buffer> {
  if (!text) return bytes(10)
  const font = ctx.mode & 1 ? 18 : 24, sx = ctx.mode & 32 ? 2 : 1, sy = ctx.mode & 16 ? 2 : 1
  const charWidth = (c: string): number => (c.codePointAt(0)! > 0x2e80 ? font : font * 0.65) * sx
  // Wrap instead of clipping: text wider than the paper is never dropped silently.
  const chars = Array.from(text)
  let used = 0

  for (let i = 0; i < chars.length; i++) {
    used += charWidth(chars[i])
    if (used > ctx.profile.widthDots && i > 0) {
      const head = chars.slice(0, i).join(''), cut = head.lastIndexOf(' ')
      const split = cut > 0 ? cut : head.length

      return Buffer.concat([await unicodeLine(ctx, chars.join('').slice(0, split)), await unicodeLine(ctx, chars.join('').slice(split).replace(/^ /, ''))])
    }
  }
  const width = Math.min(ctx.profile.widthDots, Math.max(1, Math.ceil(used)))
  const height = Math.ceil(font * 1.55 * sy)
  const esc = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&apos;' }[c]!))
  const weight = ctx.bold || ctx.mode & 8 ? 'bold' : 'normal'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><text xml:space="preserve" x="0" y="${font}" transform="scale(${sx},${sy})" font-family="${esc(ctx.profile.unicodeFont)}" font-size="${font}" font-weight="${weight}" text-decoration="${ctx.mode & 128 ? 'underline' : 'none'}">${esc(text.replace(/\t/g, '    '))}</text></svg>`

  return rasterize(await svgToMono(svg, ctx.profile), 'IMG_DEFAULT', ctx.profile)
}

async function flushUnicode(ctx: EncodeContext): Promise<void> {
  if (!ctx.pendingUnicode) return
  const line = ctx.pendingUnicode

  ctx.pendingUnicode = ''
  ctx.push(await unicodeLine(ctx, line))
}

async function addUnicode(ctx: EncodeContext, text: string): Promise<void> {
  const lines = text.split('\n')

  for (let i = 0; i < lines.length; i++) {
    ctx.pendingUnicode += lines[i]
    if (ctx.pendingUnicode.length > 2048) return invalid('Unicode line too long')
    if (i < lines.length - 1) { const line = ctx.pendingUnicode

 ctx.pendingUnicode = ''; ctx.push(await unicodeLine(ctx, line)) }
  }
}

const barcodeDefs: Record<string, [number, RegExp]> = {
  BARCODE_UPCA: [0, /^\d{11,12}$/], BARCODE_UPCE: [1, /^0\d{6,7}$/], BARCODE_JAN13: [2, /^\d{12,13}$/], BARCODE_JAN8: [3, /^\d{7,8}$/],
  BARCODE_CODE39: [4, /^[0-9A-Z .$/+%-]{1,255}$/], BARCODE_ITF: [5, /^(?:\d{2}){1,127}$/], BARCODE_CODABAR: [6, /^[A-D][0-9$:/+.-]+[A-D]$/],
  BARCODE_CODE128: [73, /^[\x20-\x7e]{1,120}$/]
}

export function barcodeBytes(value: string, mode: string): Buffer {
  const def = barcodeDefs[mode]

  if (!def) return unsupported('Unsupported barcode mode')
  const [id, re] = def

  if (!re.test(value)) return invalid('Invalid barcode data')
  if ((id === 0 && value.length === 12) || (id === 2 && value.length === 13) || (id === 3 && value.length === 8)) {
    const sum = [...value.slice(0, -1)].reverse().reduce((n, c, i) => n + Number(c) * (i % 2 === 0 ? 3 : 1), 0)

    if ((10 - sum % 10) % 10 !== Number(value.at(-1))) return invalid('Invalid barcode checksum')
  }
  if (id === 73) {
    // GS k 73 n: code set B selected with "{B"; a literal "{" is sent as "{{".
    const data = Buffer.from(`{B${value.replace(/\{/g, '{{')}`, 'ascii')

    if (data.length > 255) return invalid('CODE128 value too long')

    return Buffer.concat([bytes(GS, 107, 73, data.length), data])
  }

  return Buffer.concat([bytes(GS, 107, id), Buffer.from(value, 'ascii'), bytes(0)])
}

export function cutBytes(profile: PrinterProfile): Buffer {
  // Function B feeds to the blade (+n lines) before cutting, so the last line is not cut through.
  if (profile.cut === 'none') return bytes(ESC, 100, Math.max(profile.cutFeed, 3))

  return bytes(GS, 86, profile.cut === 'partial' ? 66 : 65, profile.cutFeed)
}

const textHandler: CommandHandler = {
  physical: true,
  async encode(ctx, cmd) {
    const text = String(cmd.payload)

    if (ctx.request.textSpecial || cmd.type === 'textAsian') return addUnicode(ctx, text)
    await flushUnicode(ctx)
    try {
      ctx.push(encodeText(text, ctx.profile.codePage, ctx.profile.replaceUnsupported))
    } catch (e) {
      // Fallback: characters outside the code page are rendered, never dropped silently.
      if (!(e instanceof PrintError) || e.code !== 'UNSUPPORTED_CHARACTER' || !loadSharp()) throw e
      await addUnicode(ctx, text)
    }
  }
}

/** Registry: new commands are added here without touching the job loop. */
export const escposCommands = new Map<string, CommandHandler>([
  ['text', textHandler],
  ['textAsian', textHandler],
  ['justify', { physical: false, encode: (ctx, c) => ctx.push(bytes(ESC, 97, justify[String(c.payload)])) }],
  ['setEmphasis', { physical: false, encode: (ctx, c) => { ctx.bold = c.payload === true; ctx.push(bytes(ESC, 69, ctx.bold ? 1 : 0)) } }],
  ['selectPrintMode', { physical: false, encode: (ctx, c) => { ctx.mode = c.payload == null ? 0 : modes[String(c.payload)]; ctx.bold = Boolean(ctx.mode & 8); ctx.push(bytes(ESC, 33, ctx.mode)) } }],
  ...(['setFontA', 'setFontB', 'setFontC'] as const).map((type, f): [string, CommandHandler] => [type, {
    physical: false, encode: ctx => { ctx.mode = (ctx.mode & ~1) | (f === 1 ? 1 : 0); ctx.push(bytes(ESC, 77, f)) }
  }]),
  ['feed', { physical: true, encode: (ctx, c) => ctx.push(bytes(ESC, 100, Number(c.payload))) }],
  ['cut', { physical: true, encode: ctx => ctx.push(cutBytes(ctx.profile)) }],
  ['pulse', {
    physical: true,
    encode: ctx => {
      if (!ctx.profile.drawer) return unsupported('Cash drawer not enabled for this printer')
      ctx.push(bytes(ESC, 112, 48, 60, 120)) // pin 2, 120 ms on / 240 ms off (escpos-php defaults)
    }
  }],
  ['close', { physical: false, encode: () => undefined }],
  ['setBarcodeHeight', { physical: false, encode: (ctx, c) => ctx.push(bytes(GS, 104, Number(c.payload))) }],
  ['setBarcodeWidth', { physical: false, encode: (ctx, c) => ctx.push(bytes(GS, 119, Number(c.payload))) }],
  ['barcode', { physical: true, encode: (ctx, c) => ctx.push(barcodeBytes(String(c.payload), String(c.extraData))) }],
  ['qrCode', {
    physical: true,
    encode: (ctx, c) => {
      const q = c.payload as { content: string; size: number; model: string }

      if (ctx.profile.qr === 'raster') return ctx.push(rasterize(qrToMono(q.content, q.size, ctx.profile.widthDots), 'IMG_DEFAULT', ctx.profile))
      const model = q.model === 'QR_MODEL_1' ? 49 : q.model === 'QR_MICRO' ? 51 : 50
      const data = Buffer.from(q.content, 'utf8')

      if (model === 51 && data.length > 15) return invalid('Micro QR payload too large')
      const len = data.length + 3

      ctx.push(Buffer.concat([qrFn(65, model, 0), qrFn(67, q.size), qrFn(69, 48), bytes(GS, 40, 107, len & 255, len >> 8, 49, 80, 48), data, qrFn(81, 48)]))
    }
  }],
  ['printBase64Image', {
    physical: true,
    encode: async (ctx, c) => {
      const mode = String(c.extraData) as ImageMode

      ctx.push(rasterize(await imageToMono(decodeBase64Image(String(c.payload)), mode, ctx.profile), mode, ctx.profile))
    }
  }]
])

export interface Encoder { encode(request: PrintRequest, profile: PrinterProfile, maxBytes?: number): Promise<Buffer> }

export const escposEncoder: Encoder = {
  async encode(request, profile, maxBytes = 8 * 1024 * 1024) {
    const parts: Buffer[] = []
    let total = 0
    const ctx: EncodeContext = {
      profile, request, mode: 0, bold: false, pendingUnicode: '',
      push(b) { total += b.length; if (total > maxBytes) throw new PrintError(413, 'OUTPUT_TOO_LARGE', 'Encoded job too large'); parts.push(b) }
    }

    ctx.push(bytes(ESC, 64, ...(profile.kanjiOff ? [FS, 46] : []), ESC, 116, profile.codePageId))
    let lastPhysical: string | undefined

    for (const cmd of request.payload) {
      const handler = escposCommands.get(cmd.type)

      if (!handler) return unsupported(`Unsupported command: ${cmd.type}`)
      if (cmd.type !== 'text' && cmd.type !== 'textAsian') await flushUnicode(ctx)
      await handler.encode(ctx, cmd)
      if (handler.physical) lastPhysical = cmd.type
    }
    await flushUnicode(ctx)
    if (profile.autoCut === 'if-missing' && lastPhysical !== 'cut') ctx.push(cutBytes(profile))

    return Buffer.concat(parts, total)
  }
}

/** Protocol registry: only protocols with an encoder are printable. */
export const encoders: Partial<Record<Protocol, Encoder>> = { escpos: escposEncoder, unknown: escposEncoder }

/** Backward-compatible entry point. */
export const encode = (request: PrintRequest, profile: PrinterProfile, maxBytes?: number): Promise<Buffer> => escposEncoder.encode(request, profile, maxBytes)
