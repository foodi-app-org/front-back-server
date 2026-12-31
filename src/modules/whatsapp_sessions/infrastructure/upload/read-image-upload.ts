import { MAX_WHATSAPP_IMAGE_BYTES, ReceivedImage } from '../../domain/outgoing-image'

interface UploadedFile {
  filename?: unknown
  createReadStream?: () => NodeJS.ReadableStream
}

/**
 * Reads an `Upload` into memory, stopping as soon as it exceeds the limit
 * (the multipart parser allows larger files for other features).
 */
export const readImageUpload = async (upload: unknown, maxBytes = MAX_WHATSAPP_IMAGE_BYTES): Promise<ReceivedImage> => {
  // graphql-upload resolves to the file, or exposes it as `{ promise }`.
  const wrapped = (upload as { promise?: Promise<UploadedFile> } | null)?.promise
  const file = (await (wrapped ?? (upload as Promise<UploadedFile | null> | UploadedFile | null))) as UploadedFile | null

  if (!file || typeof file.createReadStream !== 'function') return { ok: false, message: 'No se recibió la imagen.' }

  const filename = typeof file.filename === 'string' ? file.filename : 'imagen'
  const stream = file.createReadStream()
  const chunks: Buffer[] = []
  let size = 0

  return await new Promise<ReceivedImage>((resolve) => {
    stream.on('data', (chunk: Buffer | string) => {
      const part = typeof chunk === 'string' ? Buffer.from(chunk) : chunk

      size += part.length
      if (size > maxBytes) {
        resolve({ ok: false, message: 'La imagen supera 5 MB.' })
        ;(stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.()

        return
      }
      chunks.push(part)
    })
    stream.on('end', () => resolve({ ok: true, bytes: Buffer.concat(chunks), filename }))
    // The multipart limit (or a dropped connection) surfaces here.
    stream.on('error', (error: Error) => resolve({ ok: false, message: /limit|size/i.test(error.message) ? 'La imagen supera 5 MB.' : 'No se pudo leer la imagen.' }))
  })
}
