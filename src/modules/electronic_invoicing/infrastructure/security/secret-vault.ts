import {
 createCipheriv, createDecipheriv, randomBytes
} from 'node:crypto'

import { CredentialError } from '../../domain/ports'

/**
 * Sella secretos fiscales con AES-256-GCM. La clave maestra llega por entorno (el proceso de escritorio la obtiene del
 * almacén del sistema operativo) y nunca se guarda en la base: un respaldo robado no permite firmar. El comercio y el
 * nombre del secreto van como datos autenticados: un sobre no se puede mover a otro comercio ni a otro uso.
 */
export class SecretVaultError extends CredentialError {}

export class SecretVault {
  constructor (private readonly storeId: string, private readonly readKey: () => string | undefined = () => process.env.POS_FISCAL_MASTER_KEY) {}

  get available (): boolean { try { this.key()

 return true } catch { return false } }

  private key (): Buffer {
    const key = Buffer.from(this.readKey() ?? '', 'base64')

    if (key.length !== 32) throw new SecretVaultError('Este equipo no tiene configurada la clave que protege las credenciales fiscales')

    return key
  }

  seal (name: string, value: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv).setAAD(Buffer.from(`${this.storeId}|${name}`))
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])

    return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.')
  }

  open (name: string, sealed: string): string {
    const [version, iv, tag, data] = sealed.split('.')
    const key = this.key()

    try {
      if (version !== 'v1') throw new Error('versión')
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 }).setAAD(Buffer.from(`${this.storeId}|${name}`)).setAuthTag(Buffer.from(tag, 'base64'))

      return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
    } catch { throw new SecretVaultError('No se pudieron abrir las credenciales fiscales: la clave de este equipo no corresponde') }
  }
}
