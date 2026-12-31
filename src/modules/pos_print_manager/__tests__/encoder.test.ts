/** @jest-environment node */
import { defaultProfile, PrinterProfile } from '../domain/types'
import { encode, escposCommands } from '../infrastructure/encoder'
import {
 decodeBase64Image, imageToMono, monochrome, qrToMono, setSharpForTests
} from '../infrastructure/images'
import { count, req } from './support'

const p = (over: Partial<PrinterProfile> = {}): PrinterProfile => ({ ...defaultProfile, ...over })
const INIT = [27, 64, 28, 46, 27, 116, 2]
const png = (w: number, h: number, pixel: (x: number, y: number) => [number, number, number, number]): string => {
  const { PNG } = require('pngjs')
  const img = new PNG({ width: w, height: h })

  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; const [r, g, b, a] = pixel(x, y)

 img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = a }

  return 'data:image/png;base64,' + PNG.sync.write(img).toString('base64')
}

afterEach(() => setSharpForTests(undefined))

describe('job framing', () => {
  it('resets styles, leaves Kanji mode and selects the code page on every job', async () => {
    const out = await encode(req([{ type: 'text', payload: 'x' }, { type: 'cut' }]), p())

    expect([...out.subarray(0, 7)]).toEqual(INIT)
    expect([...(await encode(req([{ type: 'text', payload: 'x' }, { type: 'cut' }]), p({ kanjiOff: false }))).subarray(0, 5)]).toEqual([27, 64, 27, 116, 2])
  })
  it('cut uses function B with feed; partial and no-cutter variants', async () => {
    const tail = async (profile: PrinterProfile) => [...(await encode(req([{ type: 'text', payload: 'a' }, { type: 'cut' }]), profile)).subarray(8)]

    expect(await tail(p())).toEqual([29, 86, 65, 3])
    expect(await tail(p({ cut: 'partial', cutFeed: 4 }))).toEqual([29, 86, 66, 4])
    expect(await tail(p({ cut: 'none' }))).toEqual([27, 100, 3])
  })
  it('auto-cut only when the job does not already end with a cut (no double cut)', async () => {
    expect(count(await encode(req([{ type: 'text', payload: 'a' }]), p()), [29, 86])).toBe(1)
    expect(count(await encode(req([{ type: 'text', payload: 'a' }, { type: 'cut' }, { type: 'close' }]), p()), [29, 86])).toBe(1)
    expect(count(await encode(req([{ type: 'text', payload: 'a' }]), p({ autoCut: 'never' })), [29, 86])).toBe(0)
  })
  it('five copies → exactly five cuts', async () => {
    const copy = [{ type: 'text', payload: 'Ticket\n' }, { type: 'feed', payload: 2 }, { type: 'cut' }]
    const out = await encode(req([...copy, ...copy, ...copy, ...copy, ...copy, { type: 'close' }]), p())

    expect(count(out, [29, 86, 65])).toBe(5)
  })
  it('close is a no-op marker; feed 0 advances one line (legacy)', async () => {
    const out = await encode(req([{ type: 'close' }, { type: 'feed', payload: 0 }, { type: 'cut' }]), p())

    expect([...out.subarray(7)]).toEqual([27, 100, 1, 29, 86, 65, 3])
  })
})

describe('text', () => {
  it('Spanish and Portuguese in cp850', async () => {
    const out = await encode(req([{ type: 'text', payload: 'Año ñ Ñ á é í ó ú ü Ü ç ã õ ¿¡ °\n' }, { type: 'cut' }]), p())

    expect(out.includes(Buffer.from([0x41, 0xa4, 0x6f, 0x20, 0xa4, 0x20, 0xa5]))).toBe(true)
    expect(out.includes(Buffer.from([0xa0, 0x20, 0x82, 0x20, 0xa1, 0x20, 0xa2, 0x20, 0xa3, 0x20, 0x81, 0x20, 0x9a]))).toBe(true)
  })
  it('receipt typography is transliterated, not dropped (legend uses an em dash)', async () => {
    const out = await encode(req([{ type: 'text', payload: 'no fiscal — “POS” …\n' }, { type: 'cut' }]), p())

    expect(out.includes(Buffer.from('no fiscal - "POS" ...\n', 'latin1'))).toBe(true)
  })
  it('unsupported characters: explicit error without sharp, never silent removal', async () => {
    setSharpForTests(null)
    await expect(encode(req([{ type: 'text', payload: '漢字\n' }]), p())).rejects.toMatchObject({ code: 'UNSUPPORTED_CHARACTER' })
    await expect(encode(req([{ type: 'text', payload: 'x' }], 'P', true), p())).rejects.toMatchObject({ code: 'IMAGE_ENGINE_UNAVAILABLE' })
    const replaced = await encode(req([{ type: 'text', payload: '漢\n' }]), p({ replaceUnsupported: true }))

    expect(replaced.includes(Buffer.from('?\n'))).toBe(true)
  })
  it('styles: double width, emphasis, underline, fonts', async () => {
    const out = await encode(req([
      { type: 'selectPrintMode', payload: 'MODE_DOUBLE_WIDTH' }, { type: 'text', payload: 'TOTAL\n' }, { type: 'selectPrintMode' },
      { type: 'setEmphasis', payload: true }, { type: 'selectPrintMode', payload: 'MODE_UNDERLINE' }, { type: 'setFontB' }, { type: 'justify', payload: 'justifyRight' }, { type: 'cut' }
    ]), p())

    expect([...out.subarray(7, 10)]).toEqual([27, 33, 32])
    expect(out.includes(Buffer.from([27, 33, 0, 27, 69, 1, 27, 33, 128, 27, 77, 1, 27, 97, 2]))).toBe(true)
  })
})

describe('codes', () => {
  it('native QR model 2, EC level L', async () => {
    const out = await encode(req([{ type: 'qrCode', payload: { content: 'ABC', size: 6 } }, { type: 'cut' }]), p())

    expect(out.includes(Buffer.from([29, 40, 107, 4, 0, 49, 65, 50, 0, 29, 40, 107, 3, 0, 49, 67, 6, 29, 40, 107, 3, 0, 49, 69, 48, 29, 40, 107, 6, 0, 49, 80, 48, 65, 66, 67, 29, 40, 107, 3, 0, 49, 81, 48]))).toBe(true)
  })
  it('raster QR keeps the exact content, fits the paper and is banded', async () => {
    const mono = qrToMono('https://example.com/v/ABC123', 16, 384)

    expect(mono.width).toBeLessThanOrEqual(384)
    const out = await encode(req([{ type: 'qrCode', payload: { content: 'ABC', size: 16 } }, { type: 'cut' }]), p({ widthDots: 384, qr: 'raster' }))

    expect(count(out, [29, 40, 107])).toBe(0)
    expect(count(out, [29, 118, 48, 0])).toBe(3) // 29 modules × 13 dots = 377 rows → 3 bands
  })
  it('barcodes: checksum validation and CODE128 escaping', async () => {
    await expect(encode(req([{ type: 'barcode', payload: '4006381333932', extraData: 'BARCODE_JAN13' }]), p())).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    const ean = await encode(req([{ type: 'barcode', payload: '4006381333931', extraData: 'BARCODE_JAN13' }]), p())

    expect([...ean.subarray(7, 10)]).toEqual([29, 107, 2])
    const c128 = await encode(req([{ type: 'barcode', payload: 'V-{12}', extraData: 'BARCODE_CODE128' }]), p())

    expect(c128.includes(Buffer.concat([Buffer.from([29, 107, 73, 9]), Buffer.from('{BV-{{12}')]))).toBe(true)
  })
  it('drawer pulse requires an enabled drawer', async () => {
    await expect(encode(req([{ type: 'pulse' }]), p())).rejects.toMatchObject({ code: 'UNSUPPORTED_COMMAND' })
    expect((await encode(req([{ type: 'pulse' }]), p({ drawer: true, autoCut: 'never' }))).subarray(7)).toEqual(Buffer.from([27, 112, 48, 60, 120]))
  })
})

describe('images without sharp (packaged node16 build)', () => {
  beforeEach(() => setSharpForTests(null))
  it('PNG logo: transparency over white, scaled to paper, centered by justify', async () => {
    const logo = png(800, 100, (x) => x < 400 ? [0, 0, 0, 255] : [0, 0, 0, 0])
    const mono = await imageToMono(decodeBase64Image(logo), 'IMG_DEFAULT', p({ widthDots: 384 }))

    expect(mono.width).toBe(384)
    expect(mono.height).toBe(48)
    expect(mono.dots[0]).toBe(1)
    expect(mono.dots[383]).toBe(0)
    const out = await encode(req([{ type: 'justify', payload: 'justifyCenter' }, { type: 'printBase64Image', payload: logo }, { type: 'cut' }]), p({ widthDots: 384 }))

    expect(out.includes(Buffer.from([29, 118, 48, 0, 48, 0, 48, 0]))).toBe(true)
  })
  it('JPEG and GIF decode; small images are never upscaled', async () => {
    const jpeg = require('jpeg-js')
    const raw = { width: 16, height: 8, data: Buffer.alloc(16 * 8 * 4, 0) }
    const b64 = jpeg.encode(raw, 90).data.toString('base64')
    const mono = await imageToMono(decodeBase64Image(b64), 'IMG_DEFAULT', p())

    expect([mono.width, mono.height]).toEqual([16, 8])
    expect(mono.dots.every(d => d === 1)).toBe(true)
    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

    expect((await imageToMono(gif, 'IMG_DEFAULT', p())).width).toBe(1)
  })
  it('rejects corrupt, oversized and remote images', async () => {
    expect(() => decodeBase64Image('https://example.com/logo.png')).toThrow()
    expect(() => decodeBase64Image(Buffer.from('not an image').toString('base64'))).toThrow()
    const bomb = Buffer.from(png(1, 1, () => [0, 0, 0, 255]).split(',')[1], 'base64')

    bomb.writeUInt32BE(5000, 16); bomb.writeUInt32BE(5000, 20)
    await expect(imageToMono(bomb, 'IMG_DEFAULT', p())).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(imageToMono(Buffer.concat([bomb.subarray(0, 30)]), 'IMG_DEFAULT', p())).rejects.toBeDefined()
  })
  it('double width keeps the image inside the paper', async () => {
    const logo = png(600, 10, () => [0, 0, 0, 255])
    const mono = await imageToMono(decodeBase64Image(logo), 'IMG_DOUBLE_WIDTH', p({ widthDots: 384 }))

    expect(mono.width).toBe(192)
  })
})

describe('dithering', () => {
  it('threshold vs Floyd–Steinberg on a 50% grey', () => {
    const grey = new Uint8Array(100).fill(128)

    expect(monochrome(grey, 10, 10, { dither: 'threshold', threshold: 128 }).dots.every(d => d === 0)).toBe(true)
    const fs = monochrome(grey, 10, 10, { dither: 'floyd-steinberg', threshold: 128 }).dots.reduce((a, b) => a + b, 0)

    expect(fs).toBeGreaterThan(35)
    expect(fs).toBeLessThan(65)
  })
})

describe('command registry', () => {
  it('covers every esc-pos-printer action type', () => {
    for (const t of ['text', 'textAsian', 'justify', 'setEmphasis', 'selectPrintMode', 'setFontA', 'setFontB', 'setFontC', 'feed', 'cut', 'close', 'pulse', 'qrCode', 'barcode', 'printBase64Image', 'setBarcodeHeight', 'setBarcodeWidth']) {
      expect(escposCommands.has(t)).toBe(true)
    }
  })
})
