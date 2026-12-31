import {
 createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject,randomUUID, sign
} from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'

/**
 * Identity of this server for one store before api_transactions: a UUID and an Ed25519 key.
 * A billing installation belongs to a single store, so a server that hosts several stores has one
 * identity per store. The private key lives in a 0600 file outside the database (backups never copy it).
 */
export interface DeviceIdentity {
  installationId: string
  publicKeyPem: string
  /** Signs a compact EdDSA JWS with the device key. */
  signJws: (payload: Record<string, unknown>) => string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const STORE_ID = /^[\w-]{1,64}$/
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
const build = (installationId: string, privateKey: KeyObject): DeviceIdentity => ({
  installationId,
  publicKeyPem: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString(),
  signJws: payload => {
    const input = `${b64({ alg: 'EdDSA', typ: 'JWT' })}.${b64(payload)}`

    return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
  }
})

/** POS_LICENSE_DIR, else <home>/<PATH_EXTERNAL_OS>/license (next to the SQLite file). */
export const licenseDirectory = (): string =>
  process.env.POS_LICENSE_DIR || path.join(os.homedir(), String(process.env.PATH_EXTERNAL_OS ?? '.pos'), 'license')

export const loadOrCreateDeviceIdentity = (idStore: string, dir = licenseDirectory()): DeviceIdentity => {
  if (!STORE_ID.test(idStore)) throw new Error('Identificador de comercio inválido')
  const file = path.join(dir, `${idStore}.json`)
  const read = (): DeviceIdentity => {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { installationId?: unknown, privateKeyPem?: unknown }

    if (typeof stored.installationId !== 'string' || !UUID.test(stored.installationId) || typeof stored.privateKeyPem !== 'string') {
      throw new Error(`Identidad de licencia dañada en ${file}`)
    }
    const key = createPrivateKey(stored.privateKeyPem)

    if (key.asymmetricKeyType !== 'ed25519') throw new Error(`Identidad de licencia dañada en ${file}`)

    return build(stored.installationId, key)
  }

  if (fs.existsSync(file)) return read()
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const { privateKey } = generateKeyPairSync('ed25519')
  const installationId = randomUUID()
  const content = JSON.stringify({ installationId, privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })

  try {
    // wx: never overwrites an existing identity (two requests creating it at once).
    fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return read()
    throw error
  }

  return build(installationId, privateKey)
}
