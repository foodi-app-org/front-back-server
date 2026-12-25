/**
 * Carga credenciales fiscales desde el propio equipo. No hay mutación GraphQL para esto: la clave privada nunca viaja
 * por la red ni pasa por la interfaz. Uso (POS_FISCAL_MASTER_KEY en el entorno; la contraseña y el PIN, por entrada estándar):
 *   npm run fiscal:credentials -- certificate <idStore> <clave.pem> <cadena.pem>
 *   npm run fiscal:credentials -- pin <idStore>
 *   npm run fiscal:credentials -- technical-key <idStore> <idRango>
 */
import fs from 'node:fs'

import { assertUsable, openIdentity } from '../infrastructure/signature/xades-signer'
import {
 CERTIFICATE_SECRET, fiscalContext, PIN_SECRET, technicalKeySecret
} from './fiscal.factory'

/** Solo quita el salto de línea final: los espacios pueden ser parte de la contraseña. */
const clean = (value: string): string => value.replace(/\r?\n$/, '')

/** Windows informa como error EOF el fin normal de una tubería. */
export function readStdin (read: (buffer: Buffer) => number = buffer => fs.readSync(0, buffer)): string {
  const chunks: Buffer[] = []
  const buffer = Buffer.alloc(4096)

  for (;;) {
    let size = 0

    try { size = read(buffer) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EOF') throw error
    }
    if (!size) return Buffer.concat(chunks).toString('utf8')
    chunks.push(Buffer.from(buffer.subarray(0, size)))
  }
}

/** NIT o cédula del titular según el certificado; vacío si no los trae. */
const holderIds = (subject: string): string[] => [...subject.matchAll(/^(?:serialNumber|organizationIdentifier|2\.5\.4\.97)=(.*)$/gim)].map(match => match[1].replace(/\D/g, '')).filter(Boolean)

export async function loadCredential (args: readonly string[], readInput: () => string = readStdin, actorId = 'cli'): Promise<string> {
  const [kind, storeId, first, second] = args

  if (!storeId || !/^[\w-]{1,36}$/.test(storeId)) throw new Error('Indica el comercio')
  const { repository, vault } = fiscalContext(storeId)
  const save = async (name: string, value: string, hint: string | null): Promise<void> => {
    await repository.saveSecret(name, vault.seal(name, value), hint, actorId, Date.now())
    await repository.reopenBlocked(Date.now())
  }

  if (kind === 'certificate') {
    const identity = openIdentity(fs.readFileSync(first, 'utf8'), fs.readFileSync(second, 'utf8'), clean(readInput()) || undefined)

    // Antes de guardar: uno vencido no puede reemplazar al vigente.
    assertUsable(identity, new Date())
    const holder = /CN=([^\n]+)/.exec(identity.certificate.subject)?.[1] ?? 'Titular'
    const until = new Date(identity.certificate.validTo).toISOString().slice(0, 10)

    // Se guarda descifrada dentro del sobre: la contraseña original no se conserva en ningún lugar.
    await save(CERTIFICATE_SECRET, JSON.stringify({ key: identity.key.export({ type: 'pkcs8', format: 'pem' }), certificates: [identity.certificate, ...identity.chain].map(item => item.toString()).join('') }), `${holder} · vence ${until}`.slice(0, 200))

    const { issuer } = await repository.settings()
    const ids = holderIds(identity.certificate.subject)
    const own = issuer ? [issuer.documentNumber, `${issuer.documentNumber}${issuer.verificationDigit ?? ''}`] : []

    return issuer && ids.length && !ids.some(id => own.includes(id))
      ? `Certificado cargado. Revísalo: la identificación del titular (${ids.join(', ')}) no coincide con el NIT del comercio (${issuer.documentNumber})`
      : 'Certificado cargado'
  }
  const value = clean(readInput())

  if (!value.trim()) throw new Error('El valor llega por entrada estándar')
  if (kind === 'pin') { await save(PIN_SECRET, value, null)

 return 'PIN cargado' }
  if (kind === 'technical-key' && first) { await save(technicalKeySecret(first), value, null)

 return 'Clave técnica cargada' }
  throw new Error('Operación desconocida: certificate, pin o technical-key')
}

if (require.main === module) {
  loadCredential(process.argv.slice(2)).then(message => { console.info(message); process.exit(0) }, (error: unknown) => { console.error(error instanceof Error ? error.message : 'Error'); process.exit(1) })
}
