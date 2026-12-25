import { createHash, randomUUID } from 'node:crypto'

import {
 FiscalSourceError, refundDocument,saleDocument, type SaleFacts
} from '../domain/build-document'
import {
 type EligibilityReason, type FiscalSettings, saleEligibility
} from '../domain/eligibility'
import {
 big, CONTINGENCY_TYPE_CODE, finalConsumer, type FiscalDocument, type FiscalDocumentType, type FiscalIssuance, fullNumber, TYPE_CODE, usesAuthorizedRange
} from '../domain/fiscal-document'
import { adjustmentViolations, fiscalViolations } from '../domain/invariants'
import {
 acceptedVersion, afterAttempt, MONITOR_MS, operationFor, SENDING_LEASE_MS
} from '../domain/lifecycle'
import { assertRangeUsable, fenceKey } from '../domain/numbering'
import {
 CredentialError, type DocumentSealer, type FiscalIntent, type FiscalRange,
type FiscalSourceReader, type FiscalStore, NumberingError, type NumberingFence, type ServiceReply, type StoredDocument
} from '../domain/ports'

export interface EngineDeps<Tx> {
  repository: FiscalStore<Tx>
  source: FiscalSourceReader
  fence: NumberingFence
  sealer: (settings: FiscalSettings) => Promise<DocumentSealer>
  /** Autorización explícita del equipo para el ambiente de producción. */
  productionAllowed: () => boolean
  /** Tras guardar una aceptación: despierta notas en espera y cierra obligaciones de otros módulos. Idempotente. */
  accepted?: (document: StoredDocument, at: number) => Promise<void>
  now?: () => number
}

const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const RETRY_INTENT_MS = 60_000
const PREFIX: Readonly<Record<FiscalDocumentType, string>> = { INVOICE: 'fv', POS: 'fv', SUPPORT: 'ds', CREDIT_NOTE: 'nc', POS_ADJUSTMENT: 'nc', SUPPORT_ADJUSTMENT: 'nc' }

/** Hora legal de Colombia (UTC−5, sin horario de verano). */
export const colombiaTime = (ms: number): { date: string, time: string } => {
  const local = new Date(ms - 5 * 3_600_000).toISOString()

  return { date: local.slice(0, 10), time: `${local.slice(11, 19)}-05:00` }
}

class Blocked extends Error { constructor (readonly reasons: EligibilityReason[]) { super(reasons.map(reason => reason.code).join(',')) } }
class Waiting extends Error { constructor (readonly code: string, message: string, readonly maxMs = 3_600_000) { super(message) } }
class Skipped extends Error { constructor (readonly reasons: EligibilityReason[]) { super('skip') } }
const blocked = (code: string, message: string): Blocked => new Blocked([{ code, message }])

/**
 * Convierte intenciones en documentos numerados y firmados, y los transmite. Ninguna transacción queda abierta mientras
 * se espera a la DIAN; cada paso puede morir y repetirse sin duplicar consecutivos, documentos ni envíos.
 */
export class FiscalEngine<Tx = unknown> {
  private readonly now: () => number

  constructor (private readonly deps: EngineDeps<Tx>) { this.now = deps.now ?? Date.now }

  /** Procesa una intención. Devuelve el id del documento expedido o null. */
  async issue (intent: FiscalIntent): Promise<string | null> {
    const { repository } = this.deps

    try {
      return await this.issueOrThrow(intent)
    } catch (error) {
      const now = this.now()

      if (error instanceof Skipped) await repository.moveIntent(intent.id, 'PENDING', { status: 'SKIPPED', reasons: error.reasons }, now)
      else if (error instanceof Blocked) await repository.moveIntent(intent.id, 'PENDING', { status: 'BLOCKED', reasons: error.reasons }, now)
      else if (error instanceof FiscalSourceError || error instanceof CredentialError || (error instanceof NumberingError && error.code !== 'RANGE_CONFLICT')) {
        await repository.moveIntent(intent.id, 'PENDING', { status: 'BLOCKED', reasons: [{ code: 'code' in error ? String(error.code) : 'CREDENTIALS', message: error.message }] }, now)
      } else {
        // El conflicto de consecutivo se resuelve releyendo el rango: se repite enseguida. Lo demás se espacia hasta una hora.
        const conflict = error instanceof NumberingError
        const waiting = conflict || error instanceof Waiting
        const attempts = intent.attempts + 1

        await repository.moveIntent(intent.id, 'PENDING', {
          status: 'PENDING', attempts, ...(error instanceof Waiting ? { reasons: [{ code: error.code, message: error.message }] } : {}),
          nextAttemptAtMs: now + (conflict ? 1_000 : Math.min(error instanceof Waiting ? error.maxMs : 3_600_000, RETRY_INTENT_MS * 2 ** Math.min(attempts, 6)))
        }, now)
        if (!waiting) throw error
      }

      return null
    }
  }

  private async issueOrThrow (intent: FiscalIntent): Promise<string | null> {
    const { repository, source } = this.deps
    const settings = await repository.settings()

    // La obligación nació con el módulo activo: apagarlo la detiene, no la extingue.
    if (!settings.enabled) throw new Waiting('NOT_ENABLED', 'La facturación electrónica está desactivada')
    if (intent.environment === 'TEST' && settings.environment === 'PRODUCTION') throw new Skipped([{ code: 'TEST_PERIOD', message: 'La operación se registró durante las pruebas de habilitación' }])
    if (intent.environment !== settings.environment) throw new Waiting('ENVIRONMENT', 'La operación corresponde a producción y el comercio está en pruebas')
    if (settings.environment === 'PRODUCTION' && !this.deps.productionAllowed()) throw blocked('PRODUCTION_LOCKED', 'Este equipo no está autorizado para expedir en producción')
    const today = colombiaTime(this.now()).date
    let document: FiscalDocument
    let original: StoredDocument | null = null
    let saleId: string

    if (intent.sourceKind === 'SALE') {
      const sale = await source.sale(intent.sourceId)

      if (!sale) throw blocked('SALE_NOT_FOUND', 'No se encontró la venta registrada')
      document = await this.fromSale(sale, settings, today)
      saleId = sale.saleId
    } else {
      const refund = await source.refund(intent.sourceId)

      if (!refund?.completed) throw blocked('REFUND_NOT_FOUND', 'No se encontró la devolución confirmada')
      saleId = refund.saleId
      const parent = await repository.intent({ sourceKind: 'SALE', sourceId: saleId })

      if (!parent) {
        const sale = await source.sale(saleId)

        if (sale && settings.activatedAtMs !== null && sale.createdAtMs >= settings.activatedAtMs) throw new Waiting('SALE_PENDING', 'La venta aún no tiene registro fiscal')
      }
      if (!parent || parent.status === 'SKIPPED') throw new Skipped([{ code: 'SALE_WITHOUT_DOCUMENT', message: 'La venta no tiene documento electrónico que ajustar' }])
      original = await repository.document({ intentId: parent.id })
      if (original && original.environment !== settings.environment) throw new Skipped([{ code: 'TEST_PERIOD', message: 'El documento de la venta es de otro ambiente' }])
      // La nota referencia un documento validado: hasta entonces espera, sin consumir consecutivo. La espera es corta
      // porque el aviso de aceptación puede cruzarse con esta escritura.
      if (original?.status !== 'ACCEPTED') throw new Waiting('ORIGINAL_NOT_ACCEPTED', 'La nota espera a que la DIAN valide el documento de la venta', 5 * 60_000)
      document = refundDocument(original.snapshot, { ...refund, full: refund.amountMinor === original.snapshot.totals.payable },
        { documentId: original.id, number: original.fullNumber, code: original.code, issueDate: original.issuance.issueDate, typeCode: original.contingency ? CONTINGENCY_TYPE_CODE : TYPE_CODE[original.docType] }, today)
    }
    const violations = fiscalViolations(document)

    if (violations.length) throw new Blocked(violations)

    return this.expedite(intent, document, settings, saleId, original)
  }

  private async fromSale (sale: SaleFacts, settings: FiscalSettings, today: string): Promise<FiscalDocument> {
    const customer = await this.deps.source.customer(sale.clientId)
    const eligibility = saleEligibility(sale, settings, customer, await this.deps.source.vatResponsible(new Date(sale.createdAtMs)))

    if (eligibility.decision === 'SKIP') throw new Skipped(eligibility.reasons)
    if (eligibility.decision === 'BLOCK') throw new Blocked(eligibility.reasons)

    const pos = eligibility.type === 'POS' && sale.till ? { ...sale.till, location: settings.issuer!.address?.line ?? '', registerType: 'Caja principal' } : null

    return saleDocument(sale, { type: eligibility.type, issuer: settings.issuer!, counterparty: eligibility.type === 'INVOICE' && customer ? customer : finalConsumer(), dueDate: today, pos })
  }

  /** Numera, firma y guarda en una sola transacción corta y local. */
  private async expedite (intent: FiscalIntent, document: FiscalDocument, settings: FiscalSettings, saleId: string, original: StoredDocument | null): Promise<string | null> {
    const { repository, fence } = this.deps
    const sealer = await this.deps.sealer(settings)
    const now = this.now()
    const { date, time } = colombiaTime(now)

    sealer.assertUsable(new Date(now))
    const range = await repository.usableRange(document.type, settings.environment, date)

    if (!range) throw new NumberingError('NO_RANGE', 'No hay un rango de numeración para este documento')
    try { this.checkFence(range, date) } catch (error) {
      // Otro proceso pudo numerar entre las dos lecturas: solo es una restauración si el rango sigue igual al releerlo.
      if (error instanceof NumberingError && error.code === 'NUMBERING_BEHIND' && (await repository.usableRange(document.type, settings.environment, date))?.nextNumber !== range.nextNumber) throw new NumberingError('RANGE_CONFLICT', 'Otro proceso tomó el consecutivo')
      throw error
    }
    const technicalKey = document.type === 'INVOICE' ? await sealer.technicalKey(range.id) : null

    if (document.type === 'INVOICE' && !technicalKey) throw blocked('TECHNICAL_KEY', 'Falta la clave técnica del rango de facturación')
    const id = randomUUID()
    const taken = await repository.transaction(async transaction => {
      // Primero el cambio de estado: bloquea la fila y descarta a otro proceso antes de tocar la numeración.
      if (!await repository.moveIntent(intent.id, 'PENDING', { status: 'ISSUED', docType: document.type, reasons: [] }, now, transaction)) return null
      if (original) {
        const previous = await repository.adjustments(original.id, transaction)
        const violations = adjustmentViolations(original.snapshot, previous.map(note => note.snapshot), document)

        if (violations.length) throw new Blocked(violations)
      }
      const number = await repository.takeNumber(range, now, transaction)
      const issuance: FiscalIssuance = {
        prefix: range.prefix, number: number.toString(), issueDate: date, issueTime: time, environment: settings.environment,
        authorization: usesAuthorizedRange(document.type) ? { resolution: range.resolution, validFrom: range.validFrom, validTo: range.validTo, from: range.fromNumber.toString(), to: range.toNumber.toString() } : null,
        software: { name: settings.softwareName ?? '', manufacturer: settings.manufacturerName ?? '', manufacturerId: settings.manufacturerId ?? '' }
      }
      const { code, xml } = sealer.seal(document, issuance, technicalKey)
      const year = date.slice(2, 4)
      const file = await repository.nextCounter(`file-${settings.environment}-${year}`, transaction)
      const snapshot = JSON.stringify(document)

      await repository.insertDocument({
        id, intentId: intent.id, revision: await repository.revisions(intent.id, transaction) + 1, sourceKind: intent.sourceKind, sourceId: intent.sourceId, saleId, reference: intent.reference,
        docType: document.type, environment: settings.environment, rangeId: range.id, fullNumber: fullNumber(issuance), code, status: 'READY', contingency: false,
        snapshot, snapshotHash: hash(snapshot), issuance: JSON.stringify(issuance),
        // «000»: software propio. Consecutivo hexadecimal anual de archivos (anexo FE §6.5.7).
        fileName: `${PREFIX[document.type]}${document.issuer.documentNumber.padStart(10, '0')}000${year}${file.toString(16).toUpperCase().padStart(8, '0')}`,
        xml, xmlHash: hash(xml), attempts: 0, serviceFailures: 0, nextAttemptAtMs: now, originalId: original?.id ?? null,
        payableMinor: big(document.totals.payable).toString(), taxesMinor: big(document.totals.taxes).toString(), issuedAtMs: now, updatedAtMs: now
      }, transaction)

      return number
    })

    if (taken === null) return null
    // Si no se puede escribir, el documento ya es válido; la siguiente expedición repara la marca o se detiene.
    try { fence.advance(fenceKey(range), taken) } catch { /* lo resuelve checkFence */ }

    return id
  }

  /** Deja la marca al día antes de numerar: sin ella escrita, una restauración posterior no se detectaría. */
  private checkFence (range: FiscalRange, today: string): void {
    const { fence } = this.deps
    const key = fenceKey(range)
    let failure: unknown = null
    let last: bigint | null = null

    try { last = fence.last(key) } catch (error) { failure = error }
    if (!failure) assertRangeUsable(range, today, last)
    try { if (!failure) fence.advance(key, range.nextNumber - 1n) } catch (error) { failure = error }
    if (failure) throw new Waiting('NUMBERING_FENCE', 'No se puede leer o guardar el control de consecutivos: revisa el espacio y los permisos del disco', 5 * 60_000)
  }

  /** Un intento de transmisión o consulta. Devuelve falso si no había nada que hacer. */
  async transmit (documentId: string): Promise<boolean> {
    const { repository } = this.deps
    const startedAtMs = this.now()
    const lease = startedAtMs + SENDING_LEASE_MS
    const claimed = await repository.claim(documentId, startedAtMs, lease)

    if (!claimed) return false
    const { document, from } = claimed
    const operation = operationFor(from)
    let reply: ServiceReply
    let sealer: DocumentSealer | null = null
    const failed = (message: string): ServiceReply => ({ outcome: { kind: 'CONFIGURATION' }, statusCode: null, messages: [message], applicationResponse: null, trackId: null })

    try {
      // El documento conserva su ambiente aunque el comercio haya cambiado el suyo.
      const settings = { ...await repository.settings(), environment: document.environment }

      if (document.environment === 'PRODUCTION' && !this.deps.productionAllowed()) reply = failed('Este equipo no está autorizado para transmitir en producción')
      else {
        sealer = await this.deps.sealer(settings)
        sealer.assertUsable(new Date(startedAtMs))
        const gateway = sealer.gateway()

        reply = operation === 'QUERY'
          ? document.trackId ? await gateway.statusZip(document.trackId) : await gateway.status(document.code)
          : settings.testSetId && document.environment === 'TEST' ? await gateway.sendTestSet(document.fileName, document.xml, settings.testSetId) : await gateway.send(document.fileName, document.xml)
      }
    } catch (error) {
      reply = error instanceof CredentialError ? failed(error.message) : { ...failed(error instanceof Error ? error.message : 'Fallo inesperado'), outcome: { kind: 'SERVICE_FAILURE' } }
    }
    // Un resultado final solo se acepta para el documento consultado.
    if ((reply.outcome.kind === 'ACCEPTED' || reply.outcome.kind === 'REJECTED') && /^[0-9a-f]{96}$/i.test(reply.trackId ?? '') && reply.trackId!.toLowerCase() !== document.code.toLowerCase()) {
      reply = { ...failed('La respuesta de la DIAN es de otro documento'), outcome: { kind: 'SERVICE_FAILURE' } }
    }
    // La DIAN dijo que el número ya existe y no conoce este código: reenviar no lo resuelve, debe revisarlo una persona.
    const conflict = operation === 'QUERY' && reply.outcome.kind === 'NOT_FOUND' && document.duplicate !== null
    // Sin credenciales no se envió nada: el resultado de un envío anterior sigue siendo desconocido.
    const unresolved = conflict || (operation === 'QUERY' && (reply.outcome.kind === 'CONFIGURATION' || reply.outcome.kind === 'UNREACHABLE'))
    const queued = reply.statusCode === 'QUEUED'
    const serviceFailures = reply.outcome.kind === 'SERVICE_FAILURE' && !queued ? document.serviceFailures + 1 : document.serviceFailures
    const next = afterAttempt(reply.outcome, document.docType, serviceFailures, document.attempts, document.contingency)
    const endedAtMs = this.now()
    let contingency: Record<string, unknown> = {}

    // Si la nueva firma falla se conserva el resultado del envío; el siguiente fallo lo vuelve a intentar.
    if (next.contingency && sealer) try { contingency = this.contingency(document, sealer) } catch (error) { reply.messages.push(`No se pudo preparar la contingencia: ${error instanceof Error ? error.message : 'error'}`) }
    const version = next.status === 'ACCEPTED' ? acceptedVersion(document.contingency, document.contingencySent, operation) : 'CURRENT'
    const messages = conflict ? ['La DIAN ya tiene este número con otro código: concilia la numeración y vuelve a expedirlo'] : version === 'UNCONFIRMED' ? [...reply.messages, 'Confirma en la DIAN si quedó registrada la versión normal (01) o la de contingencia (04)'] : reply.messages
    const saved = await repository.finish(documentId, lease, {
      status: unresolved ? 'UNCERTAIN' : next.status, serviceFailures, statusCode: reply.statusCode, messages: JSON.stringify(messages),
      nextAttemptAtMs: next.delayMs === null ? null : endedAtMs + (conflict ? MONITOR_MS : queued ? 15_000 : next.delayMs),
      ...(conflict ? { duplicate: 'CONFIRMED' } : reply.statusCode === 'DUPLICATE' ? { duplicate: document.duplicate ?? 'SEEN' } : {}),
      // Con número repetido se consulta por el código único, no por el envío que lo descubrió.
      ...(queued && reply.trackId ? { trackId: reply.trackId } : reply.outcome.kind === 'NOT_FOUND' || reply.statusCode === 'DUPLICATE' ? { trackId: null } : {}),
      ...(reply.applicationResponse && (next.status === 'ACCEPTED' || next.status === 'REJECTED') ? { applicationResponse: reply.applicationResponse } : {}),
      ...(next.status === 'ACCEPTED' ? { acceptedAtMs: endedAtMs, versionUnconfirmed: version === 'UNCONFIRMED' } : {}), ...contingency, ...(version === 'PREVIOUS' && document.previousXml ? this.original(document, document.previousXml) : {})
    }, { operation, outcome: queued ? 'QUEUED' : reply.outcome.kind, statusCode: reply.statusCode, messages: reply.messages, xmlHash: document.xmlHash, startedAtMs, endedAtMs })

    if (saved && next.status === 'ACCEPTED') await this.deps.accepted?.(document, endedAtMs)

    return true
  }

  /** La DIAN ya tenía la versión 01: vuelve a ser la vigente y la 04, que nunca se envió, queda como evidencia. */
  private original (document: StoredDocument, xml: string): Record<string, unknown> {
    return { contingency: false, issuance: JSON.stringify({ ...document.issuance, contingency: false }), previousXml: document.xml, xml, xmlHash: hash(xml) }
  }

  /** Factura tipo 04: mismo número y código único, otro tipo y nueva firma (anexo FE §12.4). Conserva la versión anterior. */
  private contingency (document: StoredDocument, sealer: DocumentSealer): Record<string, unknown> {
    const issuance = { ...document.issuance, contingency: true }
    const xml = sealer.reseal(document.snapshot, issuance, document.code)

    return { contingency: true, issuance: JSON.stringify(issuance), previousXml: document.xml, xml, xmlHash: hash(xml) }
  }
}
