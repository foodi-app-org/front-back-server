import { randomBytes } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

/** Extension per accepted MIME type. The client file name is never trusted. */
const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

export const UPLOADED_IMAGE_MAX_BYTES = 5 * 1024 * 1024

/** Folder shared with the front's `/api/images` route (PATH_EXTERNAL_OS under $HOME). */
export const defaultImageDir = (): string =>
  path.join(os.homedir(), process.env.PATH_EXTERNAL_OS || 'app_data')

interface UploadFile {
  mimetype?: string
  createReadStream?: () => NodeJS.ReadableStream
}

export type StoreImageResult =
  | { ok: true, fileName: string, filePath: string }
  | { ok: false, message: string }

/** Stops the stream once it exceeds `maxBytes`, so oversize uploads never fill the disk. */
const byteLimit = (maxBytes: number): Transform => {
  let received = 0

  return new Transform({
    transform (chunk: Buffer, _encoding, callback) {
      received += chunk.length
      if (received > maxBytes) {
        callback(new Error('IMAGE_TOO_LARGE'))

        return
      }
      callback(null, chunk)
    }
  })
}

export const removeFileQuietly = async (filePath: string): Promise<void> => {
  await fs.promises.rm(filePath, { force: true }).catch(() => undefined)
}

/**
 * Reads a graphql-upload value (an `Upload` instance with `.promise`, or the
 * promise itself) and stores it as `<baseName>-<timestamp>-<random>.<ext>`.
 * Validates the MIME type and the size while streaming.
 */
export const storeUploadedImage = async ({
  image,
  baseName,
  imageDir = defaultImageDir(),
  maxBytes = UPLOADED_IMAGE_MAX_BYTES
}: {
  image: unknown
  baseName: string
  imageDir?: string
  maxBytes?: number
}): Promise<StoreImageResult> => {
  if (!image) return { ok: false, message: 'Selecciona una imagen.' }

  let file: UploadFile | null

  try {
    const upload = image as { promise?: Promise<UploadFile> }

    file = await (upload.promise ?? (image as Promise<UploadFile>))
  } catch {
    return { ok: false, message: 'No se pudo leer el archivo enviado.' }
  }
  if (!file || typeof file.createReadStream !== 'function') {
    return { ok: false, message: 'El archivo enviado no es válido.' }
  }

  const extension = EXTENSION_BY_MIME[String(file.mimetype ?? '').toLowerCase()]

  if (!extension) return { ok: false, message: 'Formato no permitido. Usa JPG, PNG, WEBP o GIF.' }

  // Timestamp + random suffix: several uploads in the same millisecond never collide.
  const fileName = `${baseName}-${Date.now()}-${randomBytes(4).toString('hex')}.${extension}`
  const filePath = path.join(imageDir, fileName)

  try {
    await fs.promises.mkdir(imageDir, { recursive: true })
    await pipeline(file.createReadStream(), byteLimit(maxBytes), fs.createWriteStream(filePath))
  } catch (error) {
    await removeFileQuietly(filePath)
    const tooLarge = error instanceof Error && error.message === 'IMAGE_TOO_LARGE'

    return {
      ok: false,
      message: tooLarge
        ? `La imagen supera los ${Math.max(1, Math.round(maxBytes / (1024 * 1024)))} MB.`
        : 'No se pudo guardar la imagen.'
    }
  }

  return { ok: true, fileName, filePath }
}

/**
 * Deletes a stored image, but only one this app wrote (`<prefix>…`, plain file
 * name). Never trusts a path coming from the database.
 */
export const removeStoredImage = async (
  fileName: string | null | undefined,
  prefix: string,
  imageDir: string = defaultImageDir()
): Promise<void> => {
  if (!fileName || !fileName.startsWith(prefix) || path.basename(fileName) !== fileName) return
  await removeFileQuietly(path.join(imageDir, fileName))
}
