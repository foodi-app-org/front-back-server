import type { OutgoingImage } from './whatsapp-gateway.port'

/** Same limits as the WhatsApp service: 5 MB per image, 1024-character captions. */
export const MAX_WHATSAPP_IMAGE_BYTES = 5 * 1024 * 1024
export const MAX_WHATSAPP_CAPTION_LENGTH = 1024

type ImageKind = 'jpg' | 'png' | 'webp'

const startsWith = (bytes: Buffer, signature: number[], offset = 0): boolean =>
  signature.every((value, index) => bytes[offset + index] === value)

/** Type from the file's own bytes: the filename and declared mimetype are never trusted. */
export const imageKind = (bytes: Buffer): ImageKind | null => {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp'

  return null
}

/** A file received from the client, or why it could not be read. */
export type ReceivedImage =
  | { ok: true, bytes: Buffer, filename: string }
  | { ok: false, message: string }

export type ImageValidation = { ok: true, image: OutgoingImage } | { ok: false, message: string }

export const toOutgoingImage = (bytes: Buffer, filename: string): ImageValidation => {
  if (bytes.length === 0) return { ok: false, message: 'La imagen está vacía.' }
  if (bytes.length > MAX_WHATSAPP_IMAGE_BYTES) return { ok: false, message: 'La imagen supera 5 MB.' }
  const kind = imageKind(bytes)

  if (!kind) return { ok: false, message: 'Solo se admiten imágenes JPG, PNG o WebP.' }
  const base = (filename.split(/[\\/]/).pop() ?? '').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 60)

  return { ok: true, image: { data: bytes.toString('base64'), filename: `${base || 'imagen'}.${kind}` } }
}

/**
 * Text and optional image of an outgoing message. With an image the text is
 * its caption: optional and up to 1024 characters; alone it is required.
 */
export const validateOutgoingContent = (
  text: string,
  maxText: number,
  received?: ReceivedImage | null
): { ok: true, image?: OutgoingImage } | { ok: false, message: string } => {
  if (!received) {
    return text && text.length <= maxText ? { ok: true } : { ok: false, message: `Escribe un mensaje (máx. ${maxText} caracteres) o adjunta una imagen.` }
  }
  if (!received.ok) return received
  if (text.length > MAX_WHATSAPP_CAPTION_LENGTH) return { ok: false, message: `Con imagen, el texto admite máximo ${MAX_WHATSAPP_CAPTION_LENGTH} caracteres.` }
  const validated = toOutgoingImage(received.bytes, received.filename)

  return validated.ok ? { ok: true, image: validated.image } : validated
}
