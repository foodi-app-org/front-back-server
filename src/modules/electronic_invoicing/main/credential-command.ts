/**
 * Carga de credenciales desde la aplicación de escritorio. El proceso principal pide el archivo y la contraseña con
 * diálogos del sistema y ejecuta este mismo binario en modo orden: el secreto llega por entrada estándar y nunca pasa
 * por la página, la red ni la línea de órdenes. Exige un permiso de un solo uso que solo obtiene el propietario.
 */
import {
 createHash, randomBytes, timingSafeEqual
} from 'node:crypto'

import { CredentialError } from '../domain/ports'
import { fiscalContext } from './fiscal.factory'
import { loadCredential } from './fiscal-credentials.cli'

export const CREDENTIAL_COMMAND = 'fiscal-credentials'
/** Debe coincidir con electron/src/services/fiscalCredentials.ts del front. */
export const RESULT_PREFIX = 'POS_FISCAL_RESULT '
const GRANT_SECRET = 'credential-grant'
const GRANT_MS = 10 * 60_000
const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

export async function authorizeCredential (storeId: string, actorId: string, now = Date.now()): Promise<string> {
  const { repository, vault } = fiscalContext(storeId)
  const grant = randomBytes(32).toString('base64url')

  await repository.saveSecret(GRANT_SECRET, vault.seal(GRANT_SECRET, JSON.stringify({ hash: digest(grant).toString('base64'), expiresAtMs: now + GRANT_MS, actorId })), null, actorId, now)

  return grant
}

/** Devuelve quién autorizó. Un permiso equivocado no gasta el vigente. */
export async function redeemGrant (storeId: string, grant: string, now = Date.now()): Promise<string> {
  const { repository, vault } = fiscalContext(storeId)
  const denied = new Error('El permiso para cargar credenciales no es válido o venció. Vuelve a intentarlo')
  const sealed = await repository.secret(GRANT_SECRET)

  if (!sealed) throw denied
  const { hash, expiresAtMs, actorId } = JSON.parse(vault.open(GRANT_SECRET, sealed)) as { hash: string, expiresAtMs: number, actorId: string }

  if (!timingSafeEqual(Buffer.from(hash, 'base64'), digest(grant)) || expiresAtMs < now) throw denied
  if (await repository.takeSecret(GRANT_SECRET) !== sealed) throw denied

  return actorId
}

export async function runCredentialCommand (args: readonly string[], grant = process.env.POS_FISCAL_GRANT ?? '', readInput?: () => string): Promise<{ ok: boolean, message: string }> {
  try {
    if (!/^[\w-]{1,36}$/.test(args[1] ?? '')) throw new Error('Indica el comercio')
    const actor = await redeemGrant(args[1], grant)

    return { ok: true, message: await loadCredential(args, readInput, actor) }
  } catch (error) { return { ok: false, message: shown(error) } }
}

/** Un error del sistema trae rutas del equipo: solo se muestra lo que este módulo escribió para una persona. */
const shown = (error: unknown): string =>
  error instanceof CredentialError || (error instanceof Error && error.name === 'Error' && !('code' in error)) ? error.message : 'No se pudo cargar la credencial. Revisa el archivo elegido y vuelve a intentarlo'

/** Termina el proceso cuando la línea de resultado ya salió: en macOS y Windows la tubería es asíncrona. */
export async function credentialCommandMain (args: readonly string[]): Promise<never> {
  const result = await runCredentialCommand(args)

  await new Promise<void>(resolve => { process.stdout.write(`\n${RESULT_PREFIX}${JSON.stringify(result)}\n`, () => { resolve() }) })
  process.exit(result.ok ? 0 : 1)
}
