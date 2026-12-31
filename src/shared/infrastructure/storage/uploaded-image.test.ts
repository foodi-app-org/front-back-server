/**
 * @jest-environment node
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Readable } from 'stream'

import { storeUploadedImage } from './uploaded-image'

const upload = (bytes: string | Buffer, mimetype = 'image/webp') =>
  Promise.resolve({ mimetype, createReadStream: () => Readable.from([Buffer.from(bytes)]) })

describe('storeUploadedImage', () => {
  let dir: string

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uploaded-image-')) })
  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('stores an allowed image with a server-generated name', async () => {
    const result = await storeUploadedImage({ image: upload('data', 'image/png'), baseName: 'img-x', imageDir: dir })

    expect(result).toMatchObject({ ok: true })
    if (!result.ok) return
    expect(result.fileName).toMatch(/^img-x-\d+-[0-9a-f]{8}\.png$/)
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe('data')
  })

  it('accepts a graphql-upload instance exposing `.promise`', async () => {
    const result = await storeUploadedImage({ image: { promise: upload('p') }, baseName: 'img-x', imageDir: dir })

    expect(result.ok).toBe(true)
  })

  it('rejects MIME types that are not images and writes nothing', async () => {
    const result = await storeUploadedImage({ image: upload('<svg/>', 'image/svg+xml'), baseName: 'img-x', imageDir: dir })

    expect(result).toEqual({ ok: false, message: expect.stringMatching(/Formato no permitido/) })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('rejects oversize files and deletes the partial file (IMAGE_TOO_LARGE)', async () => {
    const result = await storeUploadedImage({ image: upload(Buffer.alloc(64)), baseName: 'img-x', imageDir: dir, maxBytes: 10 })

    expect(result).toEqual({ ok: false, message: expect.stringMatching(/supera los 1 MB/) })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('rejects missing, unreadable or invalid uploads', async () => {
    expect(await storeUploadedImage({ image: null, baseName: 'img-x', imageDir: dir })).toMatchObject({ ok: false, message: 'Selecciona una imagen.' })
    expect(await storeUploadedImage({ image: Promise.reject(new Error('boom')), baseName: 'img-x', imageDir: dir }))
      .toMatchObject({ ok: false, message: 'No se pudo leer el archivo enviado.' })
    expect(await storeUploadedImage({ image: Promise.resolve({ mimetype: 'image/png' }), baseName: 'img-x', imageDir: dir }))
      .toMatchObject({ ok: false, message: 'El archivo enviado no es válido.' })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('two uploads in the same millisecond get different names', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    const [a, b] = await Promise.all([
      storeUploadedImage({ image: upload('a'), baseName: 'img-x', imageDir: dir }),
      storeUploadedImage({ image: upload('b'), baseName: 'img-x', imageDir: dir })
    ])

    expect(a.ok && b.ok).toBe(true)
    if (!a.ok || !b.ok) return
    expect(a.fileName).not.toBe(b.fileName)
    expect(fs.readFileSync(a.filePath, 'utf8')).toBe('a')
    expect(fs.readFileSync(b.filePath, 'utf8')).toBe('b')
  })
})
