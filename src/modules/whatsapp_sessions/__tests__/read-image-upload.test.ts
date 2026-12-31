/**
 * @jest-environment node
 */
import { Readable } from 'node:stream'

import { readImageUpload } from '../infrastructure/upload/read-image-upload'

const upload = (chunks: Buffer[], filename = 'promo.png') => ({ filename, createReadStream: () => Readable.from(chunks) })

describe('readImageUpload', () => {
  it('lee el archivo (directo o envuelto en { promise })', async () => {
    const bytes = Buffer.from([1, 2, 3])

    await expect(readImageUpload(Promise.resolve(upload([bytes])))).resolves.toEqual({ ok: true, bytes, filename: 'promo.png' })
    await expect(readImageUpload({ promise: Promise.resolve(upload([bytes], 'a.jpg')) })).resolves.toMatchObject({ ok: true, filename: 'a.jpg' })
  })

  it('corta al superar el límite sin acumular el resto', async () => {
    let read = 0
    const stream = new Readable({ read () { read++; this.push(read > 50 ? null : Buffer.alloc(10)) } })

    await expect(readImageUpload({ filename: 'x', createReadStream: () => stream }, 25)).resolves.toEqual({ ok: false, message: 'La imagen supera 5 MB.' })
    expect(read).toBeLessThan(50)
  })

  it('sin archivo o con error de lectura: mensaje claro', async () => {
    await expect(readImageUpload(null)).resolves.toEqual({ ok: false, message: 'No se recibió la imagen.' })
    const broken = new Readable({ read () { this.destroy(new Error('socket hang up')) } })

    await expect(readImageUpload({ filename: 'x', createReadStream: () => broken })).resolves.toEqual({ ok: false, message: 'No se pudo leer la imagen.' })
  })
})
