import {
 createCipheriv, createDecipheriv, hkdfSync, randomBytes
} from 'node:crypto'

import { MediaSourceError } from '../../domain/media-source'
import type { TokenVault } from '../../domain/ports'

const VERSION = 'v1'

/**
 * AES-256-GCM with a key derived from the installation secret (desktop) or the server secret (web).
 * The database and its backups only hold the encrypted token.
 */
export class InstallationTokenVault implements TokenVault {
  constructor (private readonly env: Readonly<Record<string, string | undefined>> = process.env) {}

  private key (context: string): Buffer {
    const secret = this.env.POS_INSTALLATION_SECRET || this.env.JWT_SECRET

    if (!secret || secret.length < 16) throw new MediaSourceError('DISABLED')

    return Buffer.from(hkdfSync('sha256', secret, context, 'pos-media-source-token-v1', 32))
  }

  seal (token: string, context: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key(context), iv)

    cipher.setAAD(Buffer.from(context))
    const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])

    return [VERSION, ...[iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64url'))].join('.')
  }

  open (sealed: string, context: string): string | null {
    const [version, iv, tag, ciphertext] = sealed.split('.')

    if (version !== VERSION || !iv || !tag || !ciphertext) return null
    const key = this.key(context)

    try {
      const authTag = Buffer.from(tag, 'base64url')

      if (authTag.length !== 16) return null
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))

      decipher.setAAD(Buffer.from(context))
      decipher.setAuthTag(authTag)

      return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8')
    } catch {
      return null
    }
  }
}
