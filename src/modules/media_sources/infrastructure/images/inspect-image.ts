import type { ImageInspector, InspectedImage } from '../../domain/ports'

/** Start-of-frame markers (every JPEG variant); C4, C8 and CC are tables, not frames. */
const isFrameMarker = (marker: number): boolean =>
  marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC
const jpeg = (bytes: Buffer): InspectedImage | null => {
  // Without the closing marker the file was cut.
  if (bytes.lastIndexOf(Buffer.from([0xFF, 0xD9])) < 0) return null
  let offset = 2

  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xFF) return null
    const marker = bytes[offset + 1]

    if (marker === 0xFF) { offset += 1; continue }
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) { offset += 2; continue }
    const length = bytes.readUInt16BE(offset + 2)

    if (length < 2) return null
    if (isFrameMarker(marker)) {
      return { mimeType: 'image/jpeg', height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
    }
    if (marker === 0xDA) return null
    offset += 2 + length
  }

  return null
}
const png = (bytes: Buffer): InspectedImage | null =>
  bytes.length >= 45 && bytes.toString('latin1', 12, 16) === 'IHDR' && bytes.includes('IEND')
    ? { mimeType: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    : null
const webp = (bytes: Buffer): InspectedImage | null => {
  if (bytes.length < 30 || bytes.readUInt32LE(4) + 8 > bytes.length) return null
  const size = (width: number, height: number): InspectedImage => ({ mimeType: 'image/webp', width, height })

  switch (bytes.toString('latin1', 12, 16)) {
    case 'VP8 ': return size(bytes.readUInt16LE(26) & 0x3FFF, bytes.readUInt16LE(28) & 0x3FFF)
    case 'VP8L': {
      const bits = bytes.readUInt32LE(21)

      return size((bits & 0x3FFF) + 1, ((bits >>> 14) & 0x3FFF) + 1)
    }
    case 'VP8X': return size(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1)
    default: return null
  }
}

/** Trusts only the bytes: the declared Content-Type and the file name are ignored. */
export const inspectImage: ImageInspector = bytes => {
  try {
    if (bytes.length < 16) return null
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) return jpeg(bytes)
    if (bytes.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n') return png(bytes)
    if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return webp(bytes)

    return null
  } catch {
    return null
  }
}
