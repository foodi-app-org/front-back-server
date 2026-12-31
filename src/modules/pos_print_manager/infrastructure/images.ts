import {
 invalid, PrinterProfile, PrintError
} from '../domain/types'

const ESC = 27, GS = 29
const bytes = (...v: number[]): Buffer => Buffer.from(v)

export const BAND = 128
export const MAX_PIXELS = 4_000_000
export const MAX_HEIGHT = 2048
export type ImageMode = 'IMG_DEFAULT' | 'IMG_DOUBLE_WIDTH' | 'IMG_DOUBLE_HEIGHT'

/** 1 = black dot. */
export interface Mono { width: number; height: number; dots: Uint8Array }

// Optional native engine. sharp 0.34 needs Node >= 18.17 and is not bundled by pkg (node16-win-x64).
type SharpFactory = (input: Buffer, options?: Record<string, unknown>) => any // sharp ships its own types; loaded lazily so the module works without it
let sharpCache: SharpFactory | null | undefined

export function loadSharp(): SharpFactory | null {
  if (sharpCache !== undefined) return sharpCache
  try { sharpCache = require('sharp') as SharpFactory } catch { sharpCache = null }

  return sharpCache
}
/** Test hook: force the pure-JS path. */
export function setSharpForTests(value: SharpFactory | null | undefined): void { sharpCache = value }

type Format = 'png' | 'jpeg' | 'gif' | 'webp'
export function sniff(b: Buffer): Format | undefined {
  if (b.subarray(0, 8).equals(bytes(137, 80, 78, 71, 13, 10, 26, 10))) return 'png'
  if (b.subarray(0, 3).equals(bytes(255, 216, 255))) return 'jpeg'
  if (/^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'gif'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'

  return undefined
}

/** Base64 / data URI → bytes, with size and magic-byte checks. No URLs: no SSRF. */
export function decodeBase64Image(value: string, maxBytes = 4 * 1024 * 1024): Buffer {
  const b64 = value.replace(/^data:image\/(?:png|jpe?g|gif|webp);base64,/i, '').replace(/\s+/g, '')

  if (!b64.length || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return invalid('Invalid base64 image')
  const b = Buffer.from(b64, 'base64')

  if (b.length > maxBytes || b.toString('base64') !== b64) return invalid('Invalid or oversized image')
  if (!sniff(b)) return invalid('Only PNG, JPEG, GIF or WebP allowed')

  return b
}

interface Rgba { width: number; height: number; data: Uint8Array }

/** Header dimensions checked before decoding (decompression bomb guard). */
function declaredSize(b: Buffer, format: Format): { width: number; height: number } | undefined {
  if (format === 'png' && b.length >= 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
  if (format === 'gif' && b.length >= 10) return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) }

  return undefined
}

function decodeJs(b: Buffer): Rgba {
  const format = sniff(b)
  const size = format && declaredSize(b, format)

  if (size && size.width * size.height > MAX_PIXELS) return invalid('Image resolution too large')
  try {
    if (format === 'png') {
      const { PNG } = require('pngjs')
      const png = PNG.sync.read(b)

      return { width: png.width, height: png.height, data: png.data }
    }
    if (format === 'jpeg') {
      const jpeg = require('jpeg-js')
      const img = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1e6, maxMemoryUsageInMB: 64 })

      return { width: img.width, height: img.height, data: img.data }
    }
    if (format === 'gif') {
      const { GifReader } = require('omggif')
      const reader = new GifReader(new Uint8Array(b))
      const data = new Uint8Array(reader.width * reader.height * 4)

      reader.decodeAndBlitFrameRGBA(0, data)

      return { width: reader.width, height: reader.height, data }
    }
  } catch (e) {
    if (e instanceof PrintError) throw e
    if ((e as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND') throw new PrintError(503, 'IMAGE_ENGINE_UNAVAILABLE', 'No image decoder available')

    return invalid('Invalid or corrupt image')
  }
  throw new PrintError(503, 'IMAGE_ENGINE_UNAVAILABLE', 'WebP requires sharp')
}

/** Alpha over white, ITU-R 601 luma, area-average downscale (never upscale). */
function toGrey(img: Rgba, maxWidth: number): { width: number; height: number; grey: Uint8Array } {
  if (img.width < 1 || img.height < 1 || img.width * img.height > MAX_PIXELS) return invalid('Invalid image size')
  const scale = Math.min(1, maxWidth / img.width, MAX_HEIGHT / img.height)
  const width = Math.max(1, Math.round(img.width * scale)), height = Math.max(1, Math.round(img.height * scale))
  const sum = new Float64Array(width * height), count = new Float64Array(width * height)

  for (let y = 0; y < img.height; y++) {
    const ty = Math.min(height - 1, Math.floor(y * scale))

    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4, a = img.data[i + 3] / 255
      const luma = 0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]
      const t = ty * width + Math.min(width - 1, Math.floor(x * scale))

      sum[t] += 255 - a * (255 - luma); count[t]++
    }
  }
  const grey = new Uint8Array(width * height)

  for (let i = 0; i < grey.length; i++) grey[i] = count[i] ? Math.round(sum[i] / count[i]) : 255

  return { width, height, grey }
}

export function monochrome(grey: Uint8Array, width: number, height: number, profile: Pick<PrinterProfile, 'dither' | 'threshold'>): Mono {
  const dots = new Uint8Array(width * height)

  if (profile.dither === 'floyd-steinberg') {
    const err = Float32Array.from(grey)

    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x, old = err[i], value = old < profile.threshold ? 0 : 255, e = old - value

      dots[i] = value === 0 ? 1 : 0
      if (x + 1 < width) err[i + 1] += e * 7 / 16
      if (y + 1 < height) {
        if (x > 0) err[i + width - 1] += e * 3 / 16
        err[i + width] += e * 5 / 16
        if (x + 1 < width) err[i + width + 1] += e / 16
      }
    }
  } else for (let i = 0; i < dots.length; i++) dots[i] = grey[i] < profile.threshold ? 1 : 0

  return { width, height, dots }
}

export function monoToPng({ width, height, dots }: Mono): Buffer {
  const { PNG } = require('pngjs')
  const image = new PNG({ width, height })

  dots.forEach((dot, index) => {
    const shade = dot ? 0 : 255

    image.data.fill(shade, index * 4, index * 4 + 3)
    image.data[index * 4 + 3] = 255
  })

  return PNG.sync.write(image, { colorType: 0 })
}

/** Fit an encoded image into the printable width and convert to 1-bit. */
export async function imageToMono(source: Buffer, mode: ImageMode, profile: PrinterProfile): Promise<Mono> {
  const maxWidth = Math.floor(profile.widthDots / (mode === 'IMG_DOUBLE_WIDTH' ? 2 : 1))
  const sharp = loadSharp()

  if (sharp) {
    try {
      const input = sharp(source, { limitInputPixels: MAX_PIXELS, failOn: 'error', animated: false })
      const meta = await input.metadata()

      if (!['png', 'jpeg', 'gif', 'webp', 'svg'].includes(meta.format)) return invalid('Unsupported image format')
      const { data, info } = await input.resize({ width: maxWidth, height: MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' }).greyscale().removeAlpha().raw().toBuffer({ resolveWithObject: true })

      return monochrome(data, info.width, info.height, profile)
    } catch (e) {
      if (e instanceof PrintError) throw e

      return invalid('Invalid or oversized image')
    }
  }
  const { width, height, grey } = toGrey(decodeJs(source), maxWidth)

  return monochrome(grey, width, height, profile)
}

/** SVG rendering (Unicode text) needs sharp; no pure-JS font engine is bundled. */
export async function svgToMono(svg: string, profile: PrinterProfile): Promise<Mono> {
  if (!loadSharp()) throw new PrintError(503, 'IMAGE_ENGINE_UNAVAILABLE', 'Unicode rendering (textSpecial/textAsian) requires sharp')

  return imageToMono(Buffer.from(svg), 'IMG_DEFAULT', { ...profile, dither: 'threshold' })
}

/** GS v 0 in bands of BAND rows (cheap printers drop large single blocks) or ESC * 24-dot stripes. */
export function rasterize(img: Mono, mode: ImageMode, profile: PrinterProfile): Buffer {
  const sx = mode === 'IMG_DOUBLE_WIDTH' ? 2 : 1, sy = mode === 'IMG_DOUBLE_HEIGHT' ? 2 : 1
  const w = img.width * sx, h = img.height * sy

  if (w > profile.widthDots) return invalid('Image exceeds paper width')
  const black = (x: number, y: number): boolean => x < w && y < h && img.dots[Math.floor(y / sy) * img.width + Math.floor(x / sx)] === 1

  if (profile.raster === 'esc-star') {
    const parts = [bytes(ESC, 51, 24)]

    for (let y = 0; y < h; y += 24) {
      const stripe = Buffer.alloc(w * 3)

      for (let x = 0; x < w; x++) for (let b = 0; b < 24; b++) if (black(x, y + b)) stripe[x * 3 + (b >> 3)] |= 128 >> (b & 7)
      parts.push(bytes(ESC, 42, 33, w & 255, w >> 8), stripe, bytes(10))
    }
    parts.push(bytes(ESC, 50))

    return Buffer.concat(parts)
  }
  const stride = Math.ceil(w / 8), parts: Buffer[] = []

  for (let y0 = 0; y0 < h; y0 += BAND) {
    const bh = Math.min(BAND, h - y0), data = Buffer.alloc(stride * bh)

    for (let y = 0; y < bh; y++) for (let x = 0; x < w; x++) if (black(x, y0 + y)) data[y * stride + (x >> 3)] |= 128 >> (x & 7)
    parts.push(bytes(GS, 118, 48, 0, stride & 255, stride >> 8, bh & 255, bh >> 8), data)
  }

  return Buffer.concat(parts)
}

/** QR as bitmap for firmwares without GS ( k; module size shrinks to fit the paper. */
export function qrToMono(content: string, size: number, widthDots: number): Mono {
  let qrImage: { matrix(text: string, ec: string): number[][] }

  try { qrImage = require('qr-image') } catch { throw new PrintError(503, 'QR_ENGINE_UNAVAILABLE', 'qr-image is required for raster QR') }
  const matrix = qrImage.matrix(content, 'L')
  const modules = matrix.length + 8, scale = Math.min(size, Math.floor(widthDots / modules))

  if (scale < 1) return invalid('QR too large for paper width')
  const side = modules * scale, dots = new Uint8Array(side * side)

  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (matrix[Math.floor(y / scale) - 4]?.[Math.floor(x / scale) - 4]) dots[y * side + x] = 1
  }

  return { width: side, height: side, dots }
}
