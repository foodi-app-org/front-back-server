import { SequelizeCancellationOperationRepository } from '@modules/sales_cancellations/infrastructure/repositories/sequelize-cancellation-operation.repository'
import { nitCheckDigit } from '@modules/third_parties/domain/third-party'
import { getEmailSender, isEmailConfigured } from '@shared/infrastructure/mail/email-sender.factory'
import type { EmailSenderPort } from '@shared/infrastructure/mail/email-sender.port'

import { FiscalDeliveryService } from '../application/fiscal-delivery'
import { colombiaTime, FiscalEngine } from '../application/fiscal-engine'
import type { FiscalSettings } from '../domain/eligibility'
import type { FiscalDocument, FiscalIssuance } from '../domain/fiscal-document'
import type {
 DocumentSealer, FiscalGateway, StoredDocument
} from '../domain/ports'
import { developmentGateway } from '../infrastructure/development/dian-simulator'
import { FiscalRepository } from '../infrastructure/repositories/fiscal.repository'
import { SequelizeFiscalSourceReader } from '../infrastructure/repositories/fiscal-source.reader'
import { FileNumberingFence } from '../infrastructure/security/numbering-fence'
import { SecretVault, SecretVaultError } from '../infrastructure/security/secret-vault'
import {
 assertUsable, openIdentity, signatureNode, type SigningIdentity
} from '../infrastructure/signature/xades-signer'
import { DianGateway } from '../infrastructure/soap/dian-gateway'
import { zipSingle } from '../infrastructure/soap/zip'
import { attachedDocument } from '../infrastructure/xml/attached-document'
import {
 documentCode, type SoftwareRegistration, ublDocument, withSignature
} from '../infrastructure/xml/ubl-document'
import { canonicalize, XML_DECLARATION } from '../infrastructure/xml/xml-node'

export const CERTIFICATE_SECRET = 'certificate'
export const PIN_SECRET = 'software-pin'
export const technicalKeySecret = (rangeId: string): string => `technical-key:${rangeId}`
/** Producción exige una autorización del equipo además de la configuración del comercio. */
export const productionAllowed = (): boolean => process.env.POS_FISCAL_ALLOW_PRODUCTION === 'true'

/**
 * Cierra las cancelaciones que debían nota crédito cuando la DIAN ya validó la de su devolución. Se concilia por barrido
 * porque la cancelación puede confirmarse después que la nota (pagos con tarjeta). Una nota de pruebas no cierra nada.
 */
export async function closeCancellations (storeId: string, source: SequelizeFiscalSourceReader): Promise<number> {
  const operations = new SequelizeCancellationOperationRepository(storeId)
  const due = await source.cancellationsToClose()

  for (const note of due) await operations.registerCreditNote(note.operationId, { reference: note.fullNumber, issuedAt: new Date(note.issuedAtMs).toISOString() }, 'fiscal')

  return due.length
}

export function fiscalContext (storeId: string, overrides: { gateway?: (settings: FiscalSettings, identity: SigningIdentity) => FiscalGateway, now?: () => number, mail?: EmailSenderPort } = {}) {
  const repository = new FiscalRepository(storeId)
  const vault = new SecretVault(storeId)
  const source = new SequelizeFiscalSourceReader(storeId)
  const fence = new FileNumberingFence(storeId)
  const open = async (name: string): Promise<string | null> => { const sealed = await repository.secret(name)

 return sealed === null ? null : vault.open(name, sealed) }
  const sealer = async (settings: FiscalSettings): Promise<DocumentSealer> => {
    const [certificate, pin] = await Promise.all([open(CERTIFICATE_SECRET), open(PIN_SECRET)])

    if (!certificate || !pin) throw new SecretVaultError('Falta cargar el certificado de firma o el PIN del software')
    const { key, certificates } = JSON.parse(certificate) as { key: string, certificates: string }
    const identity = openIdentity(key, certificates)
    const software: SoftwareRegistration = {
      id: settings.softwareId ?? '', pin, name: settings.softwareName ?? '', manufacturerId: settings.manufacturerId ?? '',
      manufacturerVerificationDigit: nitCheckDigit(settings.manufacturerId ?? ''), manufacturerName: settings.manufacturerName ?? ''
    }
    const sign = (document: FiscalDocument, issuance: FiscalIssuance, code: string): string => XML_DECLARATION + canonicalize(
      withSignature(ublDocument(document, issuance, software, code), unsigned => signatureNode(unsigned, identity, `${issuance.issueDate}T${issuance.issueTime}`)))

    return {
      assertUsable: at => { assertUsable(identity, at) },
      technicalKey: rangeId => open(technicalKeySecret(rangeId)),
      seal: (document, issuance, technicalKey) => {
        const code = documentCode(document, issuance, software, technicalKey)

        return { code, xml: sign(document, issuance, code) }
      },
      reseal: sign,
      gateway: () => overrides.gateway?.(settings, identity) ?? developmentGateway(settings.environment) ?? new DianGateway(settings.environment, identity)
    }
  }
  /** Archivo para el adquiriente: se firma al pedirlo, así una reimpresión no depende de haberlo guardado. */
  const container = async (document: StoredDocument): Promise<{ fileName: string, content: Buffer }> => {
    const certificate = await open(CERTIFICATE_SECRET)

    if (!certificate) throw new SecretVaultError('Falta cargar el certificado de firma')
    const { key, certificates } = JSON.parse(certificate) as { key: string, certificates: string }
    const identity = openIdentity(key, certificates)
    const now = (overrides.now ?? Date.now)()
    const at = colombiaTime(now)

    assertUsable(identity, new Date(now))
    const xml = XML_DECLARATION + canonicalize(withSignature(attachedDocument(document, at), unsigned => signatureNode(unsigned, identity, `${at.date}T${at.time}`)))
    // Mismo consecutivo de archivo del documento, con el prefijo de contenedor.
    const name = `ad${document.fileName.slice(2)}`

    return { fileName: `${name}.zip`, content: zipSingle(`${name}.xml`, Buffer.from(xml, 'utf8')) }
  }
  const delivery = new FiscalDeliveryService({
    document: id => repository.document({ id }), container,
    open: (row, actorId) => repository.openDelivery(row, actorId, (overrides.now ?? Date.now)()),
    close: (id, status, message, retryInMs) => { const now = (overrides.now ?? Date.now)()

 return repository.closeDelivery(id, status, message, now, retryInMs === null ? null : now + retryInMs) },
    issuerEmail: async () => (await repository.settings()).issuer?.email ?? null,
    mailReady: () => Boolean(overrides.mail) || isEmailConfigured(),
    send: mail => (overrides.mail ?? getEmailSender()).send(mail)
  })
  /** La credencial existe, se abre con la clave de este equipo y, si es el certificado, está vigente. No revela por qué falla. */
  const probe = async (name: string): Promise<boolean> => {
    try {
      const value = await open(name)

      if (!value) return false
      if (name === CERTIFICATE_SECRET) {
        const { key, certificates } = JSON.parse(value) as { key: string, certificates: string }

        assertUsable(openIdentity(key, certificates), new Date((overrides.now ?? Date.now)()))
      }

      return true
    } catch { return false }
  }
  const engine = new FiscalEngine({
    repository, source, fence, sealer, productionAllowed, now: overrides.now,
    accepted: async (document, at) => { await repository.wakeRefunds(document.reference, at) }
  })

  return { repository, vault, source, fence, engine, probe, container, delivery }
}
