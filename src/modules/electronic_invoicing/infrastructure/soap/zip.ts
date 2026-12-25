import { deflateRawSync } from 'node:zlib'

// zlib.crc32 no existe en todos los Node que empaquetan el servidor.
const TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte

  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xEDB88320 ^ (value >>> 1) : value >>> 1

  return value >>> 0
})
const crc32 = (data: Buffer): number => {
  let crc = 0xFFFFFFFF

  for (const byte of data) crc = TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8)

  return (crc ^ 0xFFFFFFFF) >>> 0
}

/** ZIP con un único archivo (formato PKZIP 2.0): lo que piden SendBillSync y SendTestSetAsync. */
export function zipSingle (name: string, content: Buffer): Buffer {
  if (!/^[\w.-]{1,100}$/.test(name)) throw new Error('Nombre de archivo inválido')
  const file = Buffer.from(name, 'ascii')
  const data = deflateRawSync(content)
  const common = Buffer.alloc(26)

  common.writeUInt16LE(20, 0)
  common.writeUInt16LE(8, 4)
  // Fecha fija (1980-01-01): el mismo XML produce el mismo ZIP en cada reintento.
  common.writeUInt16LE(0x21, 8)
  common.writeUInt32LE(crc32(content), 10)
  common.writeUInt32LE(data.length, 14)
  common.writeUInt32LE(content.length, 18)
  common.writeUInt16LE(file.length, 22)
  const localHeader = Buffer.concat([Buffer.from('504b0304', 'hex'), common, file])
  const central = Buffer.concat([Buffer.from('504b01021400', 'hex'), common, Buffer.alloc(14), file])
  const end = Buffer.alloc(22)

  end.write('504b0506', 0, 'hex')
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(localHeader.length + data.length, 16)

  return Buffer.concat([localHeader, data, central, end])
}
