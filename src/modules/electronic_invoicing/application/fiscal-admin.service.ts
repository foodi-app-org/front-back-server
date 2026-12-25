import { randomUUID } from 'node:crypto'

import type { FiscalSettings } from '../domain/eligibility'
import {
 DOCUMENT_TYPES, type FiscalDocumentType, type FiscalParty, usesAuthorizedRange
} from '../domain/fiscal-document'
import { emailOf } from '../domain/email'
import {
 fenceKey, openRange, rangeAlerts, startingNumber
} from '../domain/numbering'
import type {
 FiscalRange, FiscalStore, NumberingFence, StoredDocument
} from '../domain/ports'
import { colombiaTime } from './fiscal-engine'

export class FiscalAdminError extends Error { constructor (readonly code: string, message: string) { super(message) } }
const ensure: (condition: unknown, code: string, message: string) => asserts condition = (condition, code, message) => { if (!condition) throw new FiscalAdminError(code, message) }
const RESPONSIBILITIES = new Set(['O-13', 'O-15', 'O-23', 'O-47', 'R-99-PN'])
const DOCUMENT_CODES = new Set(['11', '12', '13', '21', '22', '31', '41', '42', '47', '48', '50', '91'])
const DATE = /^\d{4}-\d{2}-\d{2}$/

const RANGE_ALERT: Readonly<Record<string, (validTo: string) => string>> = {
  EXHAUSTED: () => 'se agotaron los números', LOW: () => 'quedan pocos números', EXPIRED: validTo => `venció el ${validTo}`, EXPIRING: validTo => `vence el ${validTo}`
}

export function checkParty (party: FiscalParty, checkDigit: (nit: string) => string): FiscalParty {
  ensure(party.person === 'NATURAL' || party.person === 'JURIDICA', 'PARTY_PERSON', 'Indica si es persona natural o jurídica')
  ensure(['01', '04', 'ZA', 'ZZ'].includes(party.taxScheme), 'PARTY_TAX', 'El tributo del contribuyente no es válido')
  ensure([party.tradeName, party.email, party.address?.line, party.address?.municipality, party.address?.department].every(value => !value || value.length <= 200) && (!party.phone || /^[\d+() -]{5,30}$/.test(party.phone)), 'PARTY_LENGTH', 'Un dato es demasiado largo o el teléfono no es válido')
  ensure(!party.economicActivity || /^\d{4}(;\d{4}){0,3}$/.test(party.economicActivity), 'PARTY_ACTIVITY', 'La actividad económica debe ser un código CIIU de 4 dígitos')
  ensure(party.legalName?.trim() && party.legalName.length <= 450, 'PARTY_NAME', 'Escribe el nombre o la razón social')
  ensure(DOCUMENT_CODES.has(party.documentCode) && /^[A-Za-z0-9]{3,20}$/.test(party.documentNumber ?? ''), 'PARTY_DOCUMENT', 'La identificación no es válida')
  const nit = party.documentCode === '31'

  ensure(!nit || /^\d{5,15}$/.test(party.documentNumber), 'PARTY_DOCUMENT', 'El NIT debe tener solo números, sin dígito de verificación')
  ensure(!nit || !party.verificationDigit || party.verificationDigit === checkDigit(party.documentNumber), 'PARTY_DIGIT', 'El dígito de verificación no corresponde al NIT')
  ensure(party.responsibilities?.length && party.responsibilities.every(code => RESPONSIBILITIES.has(code)), 'PARTY_RESPONSIBILITIES', 'Indica las responsabilidades del RUT o R-99-PN')
  ensure(!party.email || emailOf(party.email), 'PARTY_EMAIL', 'El correo no es válido')
  ensure(!party.address || (/^\d{5}$/.test(party.address.municipalityCode) && party.address.line.trim() && party.address.municipality.trim() && party.address.department.trim()), 'PARTY_ADDRESS', 'La dirección necesita municipio, departamento y línea de dirección')

  return { ...party, ...(party.email ? { email: emailOf(party.email) } : {}), legalName: party.legalName.trim(), verificationDigit: nit ? checkDigit(party.documentNumber) : null }
}

const replaceable = (document: Pick<StoredDocument, 'status' | 'duplicate'>): boolean => document.status === 'REJECTED' || document.duplicate === 'CONFIRMED'

export class FiscalAdminService<Tx = unknown> {
  constructor (private readonly repository: FiscalStore<Tx>, private readonly deps: { checkDigit: (nit: string) => string, vaultAvailable: () => boolean, productionAllowed: () => boolean, fence: NumberingFence, probe: (secret: string) => Promise<boolean>, taxesReady: () => Promise<boolean>, now?: () => number }) {}

  private get now (): number { return (this.deps.now ?? Date.now)() }

  /** Qué falta para poder activar, sin revelar ningún secreto. */
  async readiness (change: Partial<FiscalSettings> = {}) {
    const [current, ranges, hints] = await Promise.all([this.repository.settings(), this.repository.ranges(), this.repository.secretHints()])
    const settings = { ...current, ...change }
    const today = colombiaTime(this.now).date
    // El mismo criterio con que el motor elige el rango: la clave técnica debe ser la de ese.
    const open = (type: FiscalDocumentType): FiscalRange | null => openRange(ranges, type, settings.environment, today)
    const usable = (type: FiscalDocumentType): boolean => open(type) !== null
    const invoice = open('INVOICE')
    const [taxes, pin, certificate, technicalKey] = await Promise.all([this.deps.taxesReady(), this.deps.probe('software-pin'), this.deps.probe('certificate'), invoice ? this.deps.probe(`technical-key:${invoice.id}`) : false])
    const main = settings.defaultDocument
    const checks: Array<[string, string, boolean]> = [
      ['VAULT', 'Protección de credenciales disponible en este equipo', this.deps.vaultAvailable()],
      ['ISSUER', 'Datos fiscales del comercio', Boolean(settings.issuer?.address)],
      ['SOFTWARE', 'Software registrado ante la DIAN', Boolean(settings.softwareId && settings.manufacturerId && settings.manufacturerName && settings.softwareName)],
      ['PIN', 'PIN del software', pin],
      ['CERTIFICATE', 'Certificado de firma vigente', certificate],
      ['TAXES', 'Impuestos activos si el comercio responde por IVA y todos los productos activos clasificados', taxes],
      ['RANGE', 'Numeración vigente del documento principal', usable(main)],
      ['INVOICE_RANGE', 'Numeración de factura (obligatoria sobre 5 UVT o si el cliente la pide)', usable('INVOICE')],
      ['TECHNICAL_KEY', 'Clave técnica del rango de factura', technicalKey],
      ['NOTES_RANGE', 'Consecutivo de notas', usable('CREDIT_NOTE') && (main === 'INVOICE' || usable('POS_ADJUSTMENT'))],
      ['ENVIRONMENT', 'Ambiente autorizado en este equipo', settings.environment === 'TEST' || this.deps.productionAllowed()]
    ]

    return { ready: checks.every(([, , done]) => done), checks: checks.map(([code, label, done]) => ({ code, label, done })), certificate: hints.find(hint => hint.name === 'certificate')?.hint ?? null }
  }

  async updateSettings ({ emailDelivery, ...change }: Partial<Omit<FiscalSettings, 'enabled' | 'activatedAtMs' | 'emailSinceMs'>> & { emailDelivery?: boolean }, actorId: string): Promise<FiscalSettings> {
    const current = await this.repository.settings()

    ensure(!current.enabled || change.environment === undefined || change.environment === current.environment, 'ENVIRONMENT_LOCKED', 'Desactiva la facturación electrónica antes de cambiar de ambiente')
    // Activarlo no envía lo ya validado: solo cuenta desde ahora.
    const next: FiscalSettings = { ...current, ...change, ...(emailDelivery === undefined ? {} : { emailSinceMs: emailDelivery ? current.emailSinceMs ?? this.now : null }) }

    ensure(next.environment === 'TEST' || next.environment === 'PRODUCTION', 'ENVIRONMENT', 'El ambiente no es válido')
    ensure(next.defaultDocument === 'INVOICE' || next.defaultDocument === 'POS', 'DEFAULT_DOCUMENT', 'El documento principal debe ser factura o documento equivalente POS')
    ensure(next.courtesyPolicy === 'UNSET' || next.courtesyPolicy === 'REFERENCE_PRICE_WITHOUT_TAX', 'COURTESY_POLICY', 'La política de cortesías no es válida')
    ensure([next.softwareId, next.softwareName, next.manufacturerName, next.testSetId].every(value => !value || (value.length <= 200 && value.trim() === value && !/[\r\n]/.test(value))), 'SOFTWARE', 'Los datos del software no son válidos')
    ensure(!current.enabled || (next.issuer && next.softwareId && next.softwareName && next.manufacturerId && next.manufacturerName), 'ACTIVE_REQUIRED', 'Con la facturación activa no se pueden borrar los datos del comercio ni del software')

    if (change.issuer) {
      next.issuer = checkParty(change.issuer, this.deps.checkDigit)
      ensure(next.issuer.documentCode === '31' && next.issuer.address, 'ISSUER', 'El comercio necesita NIT y dirección fiscal')
    }
    if (current.enabled && next.defaultDocument !== current.defaultDocument) await this.assertReady(next)
    ensure(!next.manufacturerId || /^\d{5,15}$/.test(next.manufacturerId), 'MANUFACTURER', 'El NIT del fabricante debe tener solo números, sin dígito de verificación')
    await this.repository.saveSettings(next, actorId, this.now)
    await this.repository.reopenBlocked(this.now)

    return this.repository.settings()
  }

  private async assertReady (change: Partial<FiscalSettings> = {}): Promise<void> {
    const { ready, checks } = await this.readiness(change)

    ensure(ready, 'NOT_READY', `Falta: ${checks.filter(check => !check.done).map(check => check.label).join(', ')}`)
  }

  async setEnabled (enabled: boolean, actorId: string): Promise<FiscalSettings> {
    const current = await this.repository.settings()

    if (enabled) await this.assertReady()
    // Reactivar no factura lo vendido mientras estuvo apagado.
    if (enabled !== current.enabled) await this.repository.saveSettings({ ...current, enabled, activatedAtMs: enabled ? this.now : current.activatedAtMs }, actorId, this.now)

    return this.repository.settings()
  }

  async createRange (input: { docType: string, resolution: string, prefix: string, fromNumber: string, toNumber: string, validFrom: string, validTo: string }, actorId: string): Promise<FiscalRange> {
    ensure((DOCUMENT_TYPES as readonly string[]).includes(input.docType), 'RANGE_TYPE', 'Tipo de documento inválido')
    const docType = input.docType as FiscalDocumentType
    const authorized = usesAuthorizedRange(docType)

    ensure(/^[A-Z0-9]{0,4}$/.test(input.prefix) && (authorized || input.prefix), 'RANGE_PREFIX', 'El prefijo admite hasta 4 letras o números y es obligatorio en las notas')
    ensure(!authorized || /^\d{10,14}$/.test(input.resolution), 'RANGE_RESOLUTION', 'Escribe el número de la resolución de la DIAN')
    ensure(/^[1-9]\d{0,9}$/.test(input.fromNumber) && /^[1-9]\d{0,9}$/.test(input.toNumber) && BigInt(input.fromNumber) <= BigInt(input.toNumber), 'RANGE_NUMBERS', 'El rango de números no es válido')
    ensure(DATE.test(input.validFrom) && DATE.test(input.validTo) && input.validFrom <= input.validTo, 'RANGE_DATES', 'La vigencia no es válida')
    const { environment } = await this.repository.settings()
    const from = BigInt(input.fromNumber)
    const to = BigInt(input.toNumber)
    const same = (await this.repository.ranges()).filter(range => range.environment === environment && range.docType === docType && range.prefix === input.prefix)
    const key = fenceKey({ environment, docType, prefix: input.prefix })
    const last = this.deps.fence.last(key)

    ensure(!same.some(range => range.active && range.fromNumber <= to && from <= range.toNumber), 'RANGE_OVERLAP', 'Ya existe un rango activo con ese prefijo y esos números')
    ensure(last !== null || !same.length, 'NUMBERING_UNFENCED', 'Falta el control de consecutivos de este prefijo: concilia el rango anterior antes de crear otro')
    // Se conserva el «desde» autorizado, pero se continúa después de lo ya usado con ese prefijo.
    const next = startingNumber(from, last, same.filter(range => range.nextNumber > range.fromNumber && range.nextNumber - 1n >= from && range.nextNumber - 1n <= to).map(range => range.nextNumber - 1n))

    ensure(next <= to, 'RANGE_USED', 'Los números de ese rango son anteriores a los ya usados con ese prefijo')
    const range: FiscalRange = { id: randomUUID(), docType, environment, resolution: authorized ? input.resolution : '', prefix: input.prefix, fromNumber: from, toNumber: to, nextNumber: next, validFrom: input.validFrom, validTo: input.validTo, active: true }

    // La marca nace en cero: solo la mueven los números expedidos, así un rango mal escrito no quema numeración.
    if (last === null) this.deps.fence.advance(key, 0n)
    await this.repository.createRange(range, actorId, this.now)
    await this.repository.reopenBlocked(this.now)

    return range
  }

  async ranges () {
    const today = colombiaTime(this.now).date

    return (await this.repository.ranges()).map(range => ({ ...range, fromNumber: range.fromNumber.toString(), toNumber: range.toNumber.toString(), nextNumber: range.nextNumber.toString(), alerts: rangeAlerts(range, today) }))
  }

  /** Lo que detendrá la expedición si nadie lo atiende: numeración en uso y certificado. */
  async alerts (): Promise<Array<{ code: string, message: string }>> {
    const [{ environment }, ranges, hints] = await Promise.all([this.repository.settings(), this.repository.ranges(), this.repository.secretHints()])
    const today = colombiaTime(this.now).date
    const numbering = DOCUMENT_TYPES.flatMap(type => {
      const range = openRange(ranges, type, environment, today) ?? ranges.find(item => item.docType === type && item.environment === environment && item.active)

      return range ? rangeAlerts(range, today).map(code => ({ code, message: `Numeración ${range.prefix || range.resolution}: ${RANGE_ALERT[code](range.validTo)}` })) : []
    })
    // La fecha se guarda junto al sobre: no hace falta abrirlo.
    const until = /vence (\d{4}-\d{2}-\d{2})$/.exec(hints.find(hint => hint.name === 'certificate')?.hint ?? '')?.[1]
    const days = until ? Math.round((Date.parse(until) - Date.parse(today)) / 86_400_000) : Infinity

    return [...numbering, ...(days < 0 ? [{ code: 'CERTIFICATE_EXPIRED', message: `El certificado de firma venció el ${until}` }] : days <= 30 ? [{ code: 'CERTIFICATE_EXPIRING', message: `El certificado de firma vence el ${until}` }] : [])]
  }

  /** Tras restaurar una base o cambiar de equipo: la persona confirma el siguiente número que la DIAN no conoce. */
  async reconcileRange (id: string, next: string): Promise<void> {
    const range = (await this.repository.ranges()).find(item => item.id === id)

    ensure(range, 'RANGE_NOT_FOUND', 'El rango no existe')
    const key = fenceKey(range)

    ensure(/^[1-9]\d{0,9}$/.test(next) && BigInt(next) > (this.deps.fence.last(key) ?? 0n) && await this.repository.advanceRange(id, BigInt(next), this.now), 'RANGE_NEXT', 'El siguiente número debe estar en el rango y ser posterior a los ya usados')
    this.deps.fence.advance(key, BigInt(next) - 1n)
    await this.repository.reopenBlocked(this.now)
  }

  async setCustomer (clientId: string, party: FiscalParty, actorId: string): Promise<void> {
    // El cliente genérico del comercio lleva su mismo id: darle datos fiscales facturaría a su nombre toda venta anónima.
    ensure(clientId !== this.repository.storeId, 'GENERIC_CLIENT', 'El cliente genérico no lleva datos de facturación. Crea o elige el cliente real')
    ensure(await this.repository.clientExists(clientId), 'CLIENT_NOT_FOUND', 'El cliente no existe')
    await this.repository.saveCustomer(clientId, checkParty({ ...party }, this.deps.checkDigit), actorId, this.now)
    await this.repository.reopenBlocked(this.now)
  }

  /** Vuelve a intentar una venta o devolución bloqueada, ya corregida la causa. */
  async retry (intentId: string): Promise<void> {
    ensure(await this.repository.moveIntent(intentId, 'BLOCKED', { status: 'PENDING', nextAttemptAtMs: this.now, attempts: 0 }, this.now), 'NOT_BLOCKED', 'La operación ya no está bloqueada')
  }

  /** Si `reissue` lo admitiría ahora: no lo reemplazó ya otro documento ni está en camino. */
  async canReissue (document: Pick<StoredDocument, 'id' | 'intentId' | 'sourceKind' | 'sourceId' | 'status' | 'duplicate'>): Promise<boolean> {
    if (!replaceable(document) || document.status === 'SENDING') return false
    const [latest, intent] = await Promise.all([this.repository.document({ intentId: document.intentId }), this.repository.intent({ sourceKind: document.sourceKind, sourceId: document.sourceId })])

    return latest?.id === document.id && intent?.status === 'ISSUED'
  }

  /** Un rechazo es definitivo para su consecutivo: se expide otro documento y el rechazado se conserva. */
  async reissue (documentId: string): Promise<void> {
    const document = await this.repository.document({ id: documentId })

    ensure(document && replaceable(document), 'NOT_REJECTED', 'Solo se vuelve a expedir un documento rechazado o cuyo número ya tiene otro documento en la DIAN')
    if (document.status !== 'REJECTED') ensure(await this.repository.abandon(documentId, this.now), 'IN_PROGRESS', 'El documento se está consultando en la DIAN: intenta de nuevo en un momento')
    const latest = await this.repository.document({ intentId: document.intentId })

    ensure(latest?.id === documentId, 'ALREADY_REISSUED', 'Este documento ya se volvió a expedir')
    ensure(await this.repository.moveIntent(document.intentId, 'ISSUED', { status: 'PENDING', nextAttemptAtMs: this.now, attempts: 0 }, this.now), 'ALREADY_REISSUED', 'Este documento ya se volvió a expedir')
  }
}
