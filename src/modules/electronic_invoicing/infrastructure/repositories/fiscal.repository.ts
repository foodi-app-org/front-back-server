import { randomUUID } from 'node:crypto'

import { col, fn, Op, type Transaction, UniqueConstraintError, type WhereOptions } from 'sequelize'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import type {
 DeliveryStatus, FiscalDelivery, NewDelivery
} from '../../application/fiscal-delivery'
import type { FiscalSettings } from '../../domain/eligibility'
import type {
 FiscalDocumentType, FiscalEnvironment, FiscalParty
} from '../../domain/fiscal-document'
import { manualNoteAllowed } from '../../domain/external-note'
import type { DocumentStatus } from '../../domain/lifecycle'
import { openRange } from '../../domain/numbering'
import {
 type FiscalIntent, type FiscalRange, type FiscalStore, type IntentChange, type IntentStatus, NumberingError, type StoredDocument, type TransmissionAttempt
} from '../../domain/ports'
import {
  FiscalCounterModel, FiscalCustomerModel, fiscalDeliveryColumns, FiscalDeliveryModel, fiscalDocumentColumns, FiscalDocumentModel, fiscalIntentColumns, FiscalIntentModel, fiscalRangeColumns, FiscalRangeModel, FiscalSecretModel, FiscalSettingsModel, FiscalTransmissionModel
} from '../db/sequelize/models/sequelize-fiscal.models'
import { isInstalled } from './record-intent'

type Raw = Record<string, unknown>
/** Última fila vista: hora e id, para no perder filas que comparten milisegundo. */
export interface PageCursor { ms: number, id: string }
const before = (column: string, after: PageCursor | null): WhereOptions => after ? { [Op.or]: [{ [column]: { [Op.lt]: after.ms } }, { [column]: after.ms, id: { [Op.lt]: after.id } }] } : {}
const number = (value: unknown): number | null => value === null || value === undefined ? null : Number(value)
const parse = <T>(value: unknown, fallback: T): T => typeof value === 'string' && value ? JSON.parse(value) as T : fallback
const DOCUMENT = Object.keys(fiscalDocumentColumns)
/** Listados: sin XML ni snapshot. */
const SUMMARY = DOCUMENT.filter(name => !['xml', 'previousXml', 'applicationResponse', 'snapshot', 'issuance'].includes(name))
const toDocument = (row: Raw): StoredDocument => ({
  ...row, contingency: Boolean(row.contingency), contingencySent: Boolean(row.contingencySent), versionUnconfirmed: Boolean(row.versionUnconfirmed), snapshot: parse(row.snapshot, null as never), issuance: parse(row.issuance, null as never), messages: parse(row.messages, []),
  attempts: Number(row.attempts), serviceFailures: Number(row.serviceFailures), nextAttemptAtMs: number(row.nextAttemptAtMs), issuedAtMs: Number(row.issuedAtMs), acceptedAtMs: number(row.acceptedAtMs)
}) as unknown as StoredDocument
const toIntent = (row: Raw): FiscalIntent => ({ ...row, reasons: parse(row.reasons, []), attempts: Number(row.attempts), nextAttemptAtMs: Number(row.nextAttemptAtMs), createdAtMs: Number(row.createdAtMs) }) as unknown as FiscalIntent
const toRange = (row: Raw): FiscalRange => ({ ...row, active: Boolean(row.active), fromNumber: BigInt(String(row.fromNumber)), toNumber: BigInt(String(row.toNumber)), nextNumber: BigInt(String(row.nextNumber)) }) as unknown as FiscalRange
const HOUR_MS = 3_600_000
/** Un envío en curso más viejo que esto se interrumpió: su resultado se desconoce. */
const STUCK_MS = 15 * 60_000
const EMPTY: FiscalSettings = {
  enabled: false, environment: 'TEST', activatedAtMs: null, defaultDocument: 'POS', issuer: null, courtesyPolicy: 'UNSET',
  softwareId: null, softwareName: null, manufacturerId: null, manufacturerName: null, testSetId: null
}

export class FiscalRepository implements FiscalStore<Transaction> {
  private readonly schema: string

  constructor (readonly storeId: string) { this.schema = getTenantName(storeId) }

  transaction<T> (work: (transaction: Transaction) => Promise<T>): Promise<T> { return connect().transaction(work) }

  async settings (transaction?: Transaction): Promise<FiscalSettings> {
    const row = await FiscalSettingsModel.schema(this.schema).findOne({ where: { id: 'store' }, attributes: ['enabled', 'activatedAtMs', 'profile'], raw: true, transaction }) as unknown as Raw | null

    return row ? { ...EMPTY, ...parse<Partial<FiscalSettings>>(row.profile, {}), enabled: Boolean(row.enabled), activatedAtMs: number(row.activatedAtMs) } : { ...EMPTY }
  }

  async saveSettings (settings: FiscalSettings, actorId: string, now: number): Promise<void> {
    const { enabled, activatedAtMs, ...profile } = settings

    await FiscalSettingsModel.schema(this.schema).upsert({ id: 'store', enabled, activatedAtMs, profile: JSON.stringify(profile), updatedBy: actorId, updatedAtMs: now })
  }

  async secret (name: string): Promise<string | null> {
    const row = await FiscalSecretModel.schema(this.schema).findOne({ where: { name }, attributes: ['sealed'], raw: true }) as unknown as { sealed: string } | null

    return row?.sealed ?? null
  }

  /** Solo nombre, descripción no sensible y fecha: el sobre no sale del repositorio salvo por `secret`. */
  async secretHints (): Promise<Array<{ name: string, hint: string | null, updatedAtMs: number }>> {
    const rows = await FiscalSecretModel.schema(this.schema).findAll({ attributes: ['name', 'hint', 'updatedAtMs'], raw: true }) as unknown as Raw[]

    return rows.map(row => ({ name: String(row.name), hint: row.hint as string | null, updatedAtMs: Number(row.updatedAtMs) }))
  }

  async saveSecret (name: string, sealed: string, hint: string | null, actorId: string, now: number, transaction?: Transaction): Promise<void> {
    await FiscalSecretModel.schema(this.schema).upsert({ name, sealed, hint, updatedBy: actorId, updatedAtMs: now }, { transaction })
  }

  /** Consume un secreto de un solo uso: solo quien lo borra puede usarlo. */
  async takeSecret (name: string): Promise<string | null> {
    const sealed = await this.secret(name)

    return sealed !== null && await FiscalSecretModel.schema(this.schema).destroy({ where: { name, sealed } }) === 1 ? sealed : null
  }

  /**
   * Registra la entrega antes de enviarla. La automática es una sola fila por documento: un fallo sin envío la reabre,
   * de forma condicionada, y se descarta si una persona ya lo envió (o lo está enviando) al mismo correo después de
   * validado: una factura en contingencia enviada antes no llevaba la validación.
   */
  async openDelivery (row: NewDelivery, actorId: string, now: number): Promise<{ id: string, attempts: number } | null> {
    const table = FiscalDeliveryModel.schema(this.schema)
    const sending = row.status === 'SENDING'
    const values = { recipient: row.recipient, status: row.status, message: row.message ?? null, nextAttemptAtMs: null, startedAtMs: now, endedAtMs: sending ? null : now }
    const insert = async (change: Partial<typeof values> = {}, transaction?: Transaction): Promise<{ id: string, attempts: number }> => {
      const id = randomUUID()
      const attempts = sending ? 1 : 0

      await table.create({ id, documentId: row.documentId, source: row.source, createdBy: actorId, createdAtMs: now, attempts, ...values, ...change }, { transaction })

      return { id, attempts }
    }

    if (row.source === 'MANUAL') return insert()
    try {
      return await this.transaction(async transaction => {
        const previous = await table.findOne({ where: { documentId: row.documentId, source: 'AUTO' }, attributes: ['id', 'status', 'attempts', 'nextAttemptAtMs'], raw: true, transaction }) as unknown as Raw | null
        const due = number(previous?.nextAttemptAtMs)

        if (previous && (previous.status !== 'FAILED' || due === null || due > now)) return null
        const document = await FiscalDocumentModel.schema(this.schema).findOne({ where: { id: row.documentId }, attributes: ['acceptedAtMs'], raw: true, transaction }) as unknown as Raw | null
        const manual = await table.findAll({ where: { documentId: row.documentId, source: 'MANUAL', status: { [Op.in]: ['SENT', 'SENDING'] }, createdAtMs: { [Op.gt]: number(document?.acceptedAtMs) ?? 0 } }, attributes: ['recipient'], raw: true, transaction }) as unknown as Array<{ recipient: string }>
        const delivered = row.status !== 'SKIPPED' && manual.some(item => item.recipient.toLowerCase() === row.recipient.toLowerCase())

        if (!previous) {
          const opened = await insert(delivered ? { status: 'SKIPPED', endedAtMs: now } : {}, transaction)

          return delivered ? null : opened
        }
        const attempts = Number(previous.attempts) + (sending ? 1 : 0)
        const [changed] = await table.update(delivered ? { nextAttemptAtMs: null } : { ...values, attempts }, { where: { id: String(previous.id), status: 'FAILED', nextAttemptAtMs: due }, transaction })

        return changed === 1 && !delivered ? { id: String(previous.id), attempts } : null
      })
    } catch (error) {
      if (error instanceof UniqueConstraintError) return null
      throw error
    }
  }

  async closeDelivery (id: string, status: DeliveryStatus, message: string | null, now: number, nextAttemptAtMs: number | null = null): Promise<void> {
    await FiscalDeliveryModel.schema(this.schema).update({ status, message, endedAtMs: now, nextAttemptAtMs }, { where: { id, status: 'SENDING' } })
  }

  /** Entregas automáticas fallidas a las que les toca repetirse. */
  async deliveryRetries (sinceMs: number, now: number, limit: number): Promise<string[]> {
    const rows = await FiscalDeliveryModel.schema(this.schema).findAll({ where: { source: 'AUTO', status: 'FAILED', nextAttemptAtMs: { [Op.lte]: now }, createdAtMs: { [Op.gte]: sinceMs } }, attributes: ['documentId'], order: [['nextAttemptAtMs', 'ASC'], ['id', 'ASC']], limit, raw: true })

    return (rows as unknown as Array<{ documentId: string }>).map(row => row.documentId)
  }

  /** Cierra los reintentos anteriores a `beforeMs`: ya no se harán. */
  async settleRetries (beforeMs: number): Promise<void> {
    await FiscalDeliveryModel.schema(this.schema).update({ nextAttemptAtMs: null }, { where: { nextAttemptAtMs: { [Op.ne]: null }, source: 'AUTO', status: 'FAILED', createdAtMs: { [Op.lt]: beforeMs } } })
  }

  /**
   * Documentos que el envío automático no entregó y nadie ha enviado después a mano: falló, se interrumpió, o no se
   * intentó porque no se sabe qué versión validó la DIAN.
   */
  private async failedDeliveries (now: number): Promise<number> {
    const table = FiscalDeliveryModel.schema(this.schema)
    const { emailSinceMs } = await this.settings()
    const [rows, unconfirmed] = await Promise.all([
      table.findAll({ where: { source: 'AUTO', [Op.or]: [{ status: 'FAILED' }, { status: 'SENDING', startedAtMs: { [Op.lt]: now - STUCK_MS } }] }, attributes: ['documentId', 'createdAtMs'], raw: true }) as unknown as Promise<Raw[]>,
      emailSinceMs ? FiscalDocumentModel.schema(this.schema).findAll({ where: { status: 'ACCEPTED', versionUnconfirmed: true, environment: 'PRODUCTION', docType: { [Op.in]: ['INVOICE', 'CREDIT_NOTE'] }, acceptedAtMs: { [Op.gte]: emailSinceMs } }, attributes: ['id', 'acceptedAtMs', 'snapshot'], raw: true }) as unknown as Promise<Raw[]> : []
    ])
    // Sin correo registrado no había a quién enviarlo.
    const failed = [...rows, ...unconfirmed.filter(row => parse<StoredDocument['snapshot'] | null>(row.snapshot, null)?.counterparty.email?.trim()).map(row => ({ documentId: row.id, createdAtMs: row.acceptedAtMs }))]

    if (!failed.length) return 0
    const sent = await table.findAll({ where: { source: 'MANUAL', status: 'SENT', createdAtMs: { [Op.gte]: Math.min(...failed.map(row => Number(row.createdAtMs))) } }, attributes: ['documentId', 'createdAtMs'], raw: true }) as unknown as Raw[]
    const last = new Map<string, number>()

    for (const row of sent) last.set(String(row.documentId), Math.max(last.get(String(row.documentId)) ?? 0, Number(row.createdAtMs)))

    return failed.filter(row => (last.get(String(row.documentId)) ?? -1) < Number(row.createdAtMs)).length
  }

  async deliveries (documentId: string): Promise<FiscalDelivery[]> {
    const rows = await FiscalDeliveryModel.schema(this.schema).findAll({ where: { documentId }, attributes: Object.keys(fiscalDeliveryColumns).filter(name => name !== 'createdBy'), order: [['createdAtMs', 'DESC'], ['id', 'DESC']], limit: 50, raw: true }) as unknown as Raw[]

    return rows.map(row => ({ ...row, attempts: Number(row.attempts), nextAttemptAtMs: number(row.nextAttemptAtMs), createdAtMs: Number(row.createdAtMs), endedAtMs: number(row.endedAtMs) }) as unknown as FiscalDelivery)
  }

  /** Facturas y notas validadas desde `sinceMs` (y antes de `untilMs`) sin entrega automática. El tiquete POS no identifica al comprador. */
  async undelivered (sinceMs: number, untilMs: number | null, limit: number): Promise<string[]> {
    const rows = await FiscalDocumentModel.schema(this.schema).findAll({
      where: { status: 'ACCEPTED', versionUnconfirmed: false, environment: 'PRODUCTION', docType: { [Op.in]: ['INVOICE', 'CREDIT_NOTE'] }, acceptedAtMs: { [Op.gte]: sinceMs, ...(untilMs === null ? {} : { [Op.lt]: untilMs }) } }, attributes: ['id'], order: [['acceptedAtMs', 'ASC'], ['id', 'ASC']], raw: true
    }) as unknown as Array<{ id: string }>
    const done = new Set((await FiscalDeliveryModel.schema(this.schema).findAll({ where: { source: 'AUTO', createdAtMs: { [Op.gte]: sinceMs } }, attributes: ['documentId'], raw: true }) as unknown as Array<{ documentId: string }>).map(row => row.documentId))

    return rows.map(row => row.id).filter(id => !done.has(id)).slice(0, limit)
  }

  async saveCustomer (clientId: string, party: FiscalParty, actorId: string, now: number): Promise<void> {
    await FiscalCustomerModel.schema(this.schema).upsert({ clientId, party: JSON.stringify(party), updatedBy: actorId, updatedAtMs: now })
  }

  async ranges (): Promise<FiscalRange[]> {
    return (await FiscalRangeModel.schema(this.schema).findAll({ attributes: Object.keys(fiscalRangeColumns), order: [['docType', 'ASC'], ['validFrom', 'ASC'], ['fromNumber', 'ASC'], ['createdAtMs', 'ASC']], raw: true }) as unknown as Raw[]).map(toRange)
  }

  async createRange (range: FiscalRange, actorId: string, now: number, transaction?: Transaction): Promise<void> {
    await FiscalRangeModel.schema(this.schema).create({ ...range, fromNumber: range.fromNumber.toString(), toNumber: range.toNumber.toString(), nextNumber: range.nextNumber.toString(), createdBy: actorId, createdAtMs: now, updatedAtMs: now }, { transaction })
  }

  /** Rango utilizable más antiguo: agota una resolución antes de pasar a la siguiente. */
  async usableRange (docType: FiscalDocumentType, environment: FiscalEnvironment, today: string): Promise<FiscalRange | null> {
    const ranges = await this.ranges()

    return openRange(ranges, docType, environment, today) ?? ranges.find(range => range.docType === docType && range.environment === environment && range.active) ?? null
  }

  /**
   * Toma el consecutivo con comparación e intercambio sobre `nextNumber`: aunque dos procesos lean el mismo valor, solo
   * uno lo obtiene. Va en la transacción que inserta el documento, así un fallo devuelve el número sin dejar hueco.
   */
  async takeNumber (range: FiscalRange, now: number, transaction: Transaction): Promise<bigint> {
    const [changed] = await FiscalRangeModel.schema(this.schema).update({ nextNumber: (range.nextNumber + 1n).toString(), updatedAtMs: now }, {
      where: { id: range.id, active: true, nextNumber: range.nextNumber.toString(), toNumber: { [Op.gte]: range.nextNumber.toString() } }, transaction
    })

    if (changed !== 1) throw new NumberingError('RANGE_CONFLICT', 'Otro proceso tomó el consecutivo')

    return range.nextNumber
  }

  /** Avance manual tras conciliar una base restaurada: solo hacia adelante. Admite el siguiente al último: rango agotado. */
  async advanceRange (id: string, next: bigint, now: number): Promise<boolean> {
    const [changed] = await FiscalRangeModel.schema(this.schema).update({ nextNumber: next.toString(), updatedAtMs: now }, { where: { id, nextNumber: { [Op.lte]: next.toString() }, toNumber: { [Op.gte]: (next - 1n).toString() } } })

    return changed === 1
  }

  async closeRange (id: string, now: number): Promise<boolean> {
    const [changed] = await FiscalRangeModel.schema(this.schema).update({ active: false, updatedAtMs: now }, { where: { id, active: true } })

    return changed === 1
  }

  /** Contador de archivos enviados; reinicia cada año (anexo FE §6.5.7). */
  async nextCounter (name: string, transaction: Transaction): Promise<number> {
    const table = FiscalCounterModel.schema(this.schema)

    await table.bulkCreate([{ name, value: 0 }], { transaction, ignoreDuplicates: true })
    await table.increment('value', { by: 1, where: { name }, transaction })
    const row = await table.findOne({ where: { name }, attributes: ['value'], transaction, raw: true }) as unknown as { value: number | string }

    return Number(row.value)
  }

  async intent (where: WhereOptions, transaction?: Transaction): Promise<FiscalIntent | null> {
    const row = await FiscalIntentModel.schema(this.schema).findOne({ where, attributes: Object.keys(fiscalIntentColumns), raw: true, transaction }) as unknown as Raw | null

    return row ? toIntent(row) : null
  }

  async dueIntents (now: number, limit: number): Promise<FiscalIntent[]> {
    const rows = await FiscalIntentModel.schema(this.schema).findAll({ where: { status: 'PENDING', nextAttemptAtMs: { [Op.lte]: now } }, attributes: Object.keys(fiscalIntentColumns), order: [['createdAtMs', 'ASC'], ['id', 'ASC']], limit, raw: true })

    return (rows as unknown as Raw[]).map(toIntent)
  }

  async intents (status: IntentStatus, limit: number, after: PageCursor | null = null): Promise<FiscalIntent[]> {
    const rows = await FiscalIntentModel.schema(this.schema).findAll({ where: { status, ...before('createdAtMs', after) }, attributes: Object.keys(fiscalIntentColumns), order: [['createdAtMs', 'DESC'], ['id', 'DESC']], limit, raw: true })

    return (rows as unknown as Raw[]).map(toIntent)
  }

  /** Obligaciones de las devoluciones de una venta. */
  async refundIntents (reference: string, limit: number): Promise<FiscalIntent[]> {
    const rows = await FiscalIntentModel.schema(this.schema).findAll({ where: { reference, sourceKind: 'REFUND' }, attributes: Object.keys(fiscalIntentColumns), order: [['createdAtMs', 'ASC'], ['id', 'ASC']], limit, raw: true })

    return (rows as unknown as Raw[]).map(toIntent)
  }

  /** Cambia una intención solo si sigue en el estado esperado; falso = otro proceso la resolvió. */
  async moveIntent (id: string, from: IntentStatus, change: IntentChange, now: number, transaction?: Transaction): Promise<boolean> {
    const [changed] = await FiscalIntentModel.schema(this.schema).update({
      status: change.status, updatedAtMs: now, ...(change.reasons ? { reasons: JSON.stringify(change.reasons) } : {}), ...(change.docType === undefined ? {} : { docType: change.docType }),
      ...(change.nextAttemptAtMs === undefined ? {} : { nextAttemptAtMs: change.nextAttemptAtMs }), ...(change.attempts === undefined ? {} : { attempts: change.attempts })
    }, { where: { id, status: from }, transaction })

    return changed === 1
  }

  async reopenBlocked (now: number): Promise<number> {
    const [changed] = await FiscalIntentModel.schema(this.schema).update({ status: 'PENDING', attempts: 0, nextAttemptAtMs: now, updatedAtMs: now }, { where: { status: 'BLOCKED' } })

    return changed
  }

  async wakeRefunds (reference: string, now: number): Promise<void> {
    await FiscalIntentModel.schema(this.schema).update({ nextAttemptAtMs: now, updatedAtMs: now }, { where: { reference, sourceKind: 'REFUND', status: 'PENDING' } })
  }

  async clientExists (clientId: string): Promise<boolean> { return await models.Client.schema(this.schema).count({ where: { cliId: clientId } }) > 0 }

  async abandon (id: string, now: number): Promise<boolean> {
    const [changed] = await FiscalDocumentModel.schema(this.schema).update({ status: 'REJECTED', nextAttemptAtMs: null, updatedAtMs: now }, { where: { id, status: 'UNCERTAIN', duplicate: 'CONFIRMED' } })

    return changed === 1
  }

  async insertDocument (row: Raw, transaction: Transaction): Promise<void> { await FiscalDocumentModel.schema(this.schema).create(row as never, { transaction }) }

  async document (where: WhereOptions, transaction?: Transaction): Promise<StoredDocument | null> {
    const row = await FiscalDocumentModel.schema(this.schema).findOne({ where, attributes: DOCUMENT, order: [['revision', 'DESC']], raw: true, transaction }) as unknown as Raw | null

    return row ? toDocument(row) : null
  }

  async documents (where: WhereOptions, limit: number): Promise<StoredDocument[]> {
    return (await FiscalDocumentModel.schema(this.schema).findAll({ where, attributes: SUMMARY, order: [['issuedAtMs', 'DESC'], ['id', 'DESC']], limit, raw: true }) as unknown as Raw[]).map(toDocument)
  }

  documentPage (filter: { status: string | null, docType: string | null, after: PageCursor | null }, limit: number): Promise<StoredDocument[]> {
    return this.documents({
      ...(filter.status ? { status: filter.status } : {}), ...(filter.docType ? { docType: filter.docType } : {}), ...before('issuedAtMs', filter.after)
    }, limit)
  }

  /** Notas vigentes sobre un documento (con su snapshot), para no ajustar más de lo facturado. */
  async adjustments (originalId: string, transaction?: Transaction): Promise<StoredDocument[]> {
    return (await FiscalDocumentModel.schema(this.schema).findAll({ where: { originalId, status: { [Op.ne]: 'REJECTED' } }, attributes: DOCUMENT, raw: true, transaction }) as unknown as Raw[]).map(toDocument)
  }

  async dueDocuments (now: number, limit: number): Promise<string[]> {
    const rows = await FiscalDocumentModel.schema(this.schema).findAll({
      where: { [Op.or]: [{ status: { [Op.in]: ['READY', 'UNCERTAIN'] }, nextAttemptAtMs: { [Op.lte]: now } }, { status: 'SENDING', leaseUntilMs: { [Op.lt]: now } }] },
      attributes: ['id'], order: [['issuedAtMs', 'ASC'], ['id', 'ASC']], limit, raw: true
    })

    return (rows as unknown as Raw[]).map(row => String(row.id))
  }

  /** Toma un documento para transmitirlo. Un arrendamiento vencido equivale a resultado desconocido. */
  async claim (id: string, now: number, leaseUntilMs: number): Promise<{ document: StoredDocument, from: DocumentStatus } | null> {
    return this.transaction(async transaction => {
      const document = await this.document({ id }, transaction)

      if (!document) return null
      const raw = await FiscalDocumentModel.schema(this.schema).findOne({ where: { id }, attributes: ['leaseUntilMs'], raw: true, transaction }) as unknown as Raw
      const expired = document.status === 'SENDING' && Number(raw.leaseUntilMs) < now

      if (!expired && !((document.status === 'READY' || document.status === 'UNCERTAIN') && (document.nextAttemptAtMs ?? Infinity) <= now)) return null
      const sendsContingency = document.contingency && document.status === 'READY'
      const [changed] = await FiscalDocumentModel.schema(this.schema).update({ status: 'SENDING', leaseUntilMs, attempts: document.attempts + 1, updatedAtMs: now, ...(sendsContingency ? { contingencySent: true } : {}) }, {
        where: { id, status: document.status, attempts: document.attempts }, transaction
      })

      return changed === 1 ? { document: { ...document, attempts: document.attempts + 1, contingencySent: document.contingencySent || sendsContingency }, from: expired ? 'UNCERTAIN' : document.status } : null
    })
  }

  /** Registra el resultado y la bitácora juntos. Solo quien conserva el arrendamiento puede escribirlo. */
  async finish (id: string, leaseUntilMs: number, change: Raw, attempt: TransmissionAttempt): Promise<boolean> {
    return this.transaction(async transaction => {
      const [changed] = await FiscalDocumentModel.schema(this.schema).update({ ...change, leaseUntilMs: null, updatedAtMs: attempt.endedAtMs }, { where: { id, status: 'SENDING', leaseUntilMs }, transaction })

      await FiscalTransmissionModel.schema(this.schema).create({ id: randomUUID(), documentId: id, ...attempt, messages: JSON.stringify(attempt.messages) }, { transaction })

      return changed === 1
    })
  }

  async transmissions (documentId: string): Promise<Array<TransmissionAttempt & { id: string }>> {
    const rows = await FiscalTransmissionModel.schema(this.schema).findAll({ where: { documentId }, attributes: ['id', 'operation', 'outcome', 'statusCode', 'messages', 'xmlHash', 'startedAtMs', 'endedAtMs'], order: [['startedAtMs', 'ASC']], limit: 200, raw: true })

    return (rows as unknown as Raw[]).map(row => ({ ...row, messages: parse(row.messages, []), startedAtMs: Number(row.startedAtMs), endedAtMs: Number(row.endedAtMs) }) as unknown as TransmissionAttempt & { id: string })
  }

  async revisions (intentId: string, transaction: Transaction): Promise<number> { return FiscalDocumentModel.schema(this.schema).count({ where: { intentId }, transaction }) }

  /** Próxima hora con trabajo; null si no queda nada automático. */
  async nextIntentAtMs (): Promise<number | null> {
    const at = await FiscalIntentModel.schema(this.schema).min('nextAttemptAtMs', { where: { status: 'PENDING' } }) as number | string | null

    return at === null ? null : Number(at)
  }

  async nextDocumentAtMs (): Promise<number | null> {
    const times = (await Promise.all([
      FiscalDocumentModel.schema(this.schema).min('nextAttemptAtMs', { where: { status: { [Op.in]: ['READY', 'UNCERTAIN'] } } }),
      FiscalDocumentModel.schema(this.schema).min('leaseUntilMs', { where: { status: 'SENDING' } })
    ]) as Array<number | string | null>).filter(value => value !== null).map(Number)

    return times.length ? Math.min(...times) : null
  }

  /** Totales expedidos en un período por tipo, estado y ambiente. Las notas restan: quien lee decide el signo. */
  async periodSummary (fromMs: number, toMs: number): Promise<Array<{ docType: string, environment: string, status: string, documents: number, payableMinor: string, taxesMinor: string }>> {
    const rows = await FiscalDocumentModel.schema(this.schema).findAll({
      where: { issuedAtMs: { [Op.gte]: fromMs, [Op.lt]: toMs } }, group: ['docType', 'environment', 'status'], raw: true,
      attributes: ['docType', 'environment', 'status', [fn('COUNT', col('id')), 'documents'], [fn('SUM', col('payableMinor')), 'payable'], [fn('SUM', col('taxesMinor')), 'taxes']]
    }) as unknown as Raw[]

    return rows.map(row => ({ docType: String(row.docType), environment: String(row.environment), status: String(row.status), documents: Number(row.documents), payableMinor: String(row.payable), taxesMinor: String(row.taxes) }))
  }

  /** Expedidos hace más de una hora que la DIAN aún no recibe o, salvo que se pida solo READY, no confirma. */
  private unsentFilter (now: number, statuses: DocumentStatus[] = ['READY', 'UNCERTAIN']): WhereOptions { return { status: { [Op.in]: statuses }, issuedAtMs: { [Op.lt]: now - HOUR_MS } } }

  /** Rechazados que nadie ha reemplazado. En producción, uno de pruebas ya no se puede volver a expedir. */
  private async openRejections (environment: FiscalEnvironment): Promise<number> {
    const documents = FiscalDocumentModel.schema(this.schema)
    const rejected = await documents.findAll({ where: { status: 'REJECTED', ...(environment === 'PRODUCTION' ? { environment } : {}) }, attributes: ['intentId', 'revision'], raw: true }) as unknown as Raw[]

    if (!rejected.length) return 0
    const intentId = { [Op.in]: [...new Set(rejected.map(row => String(row.intentId)))] }
    const [issued, latest] = await Promise.all([
      FiscalIntentModel.schema(this.schema).findAll({ where: { id: intentId, status: 'ISSUED' }, attributes: ['id'], raw: true }) as unknown as Promise<Raw[]>,
      documents.findAll({ where: { intentId }, attributes: ['intentId', [fn('MAX', col('revision')), 'last']], group: ['intentId'], raw: true }) as unknown as Promise<Raw[]>
    ])
    const open = new Set(issued.map(row => String(row.id)))
    const last = new Map(latest.map(row => [String(row.intentId), Number(row.last)]))

    return rejected.filter(row => open.has(String(row.intentId)) && last.get(String(row.intentId)) === Number(row.revision)).length
  }

  /** Lo que requiere a una persona. Null si el comercio nunca activó el módulo. */
  async attention (now = Date.now()): Promise<{ blocked: number, rejected: number, unsent: number, unsentSinceMs: number | null, unsentReason: string | null, deliveryFailed: number } | null> {
    const { activatedAtMs, environment } = await this.settings()

    if (activatedAtMs === null) return null
    const documents = FiscalDocumentModel.schema(this.schema)
    const [blocked, rejected, unsent, oldest, deliveryFailed] = await Promise.all([
      FiscalIntentModel.schema(this.schema).count({ where: { status: 'BLOCKED' } }), this.openRejections(environment), documents.count({ where: this.unsentFilter(now) }),
      documents.findOne({ where: this.unsentFilter(now), attributes: ['issuedAtMs', 'messages'], order: [['issuedAtMs', 'ASC'], ['id', 'ASC']], raw: true }) as unknown as Promise<Raw | null>, this.failedDeliveries(now)
    ])

    return { blocked, rejected, unsent, unsentSinceMs: number(oldest?.issuedAtMs), unsentReason: parse<string[]>(oldest?.messages, []).at(-1) ?? null, deliveryFailed }
  }

  /** Si se puede registrar una nota de fuera para esa devolución (regla: domain/external-note). */
  async manualNoteAllowed (intent: Pick<FiscalIntent, 'sourceKind' | 'sourceId' | 'reference' | 'environment' | 'status'>, transaction?: Transaction): Promise<boolean> {
    if (intent.sourceKind !== 'REFUND') return false
    const documents = FiscalDocumentModel.schema(this.schema)
    const [{ enabled }, notes, sale] = [
      await this.settings(transaction), await documents.findAll({ where: { sourceKind: 'REFUND', sourceId: intent.sourceId }, attributes: ['status'], raw: true, transaction }) as unknown as Array<{ status: DocumentStatus }>,
      await this.intent({ sourceKind: 'SALE', reference: intent.reference }, transaction)
    ]
    const original = sale && await documents.findOne({ where: { intentId: sale.id }, attributes: ['status'], order: [['revision', 'DESC']], raw: true, transaction }) as unknown as { status: DocumentStatus } | null

    return manualNoteAllowed({ environment: intent.environment, status: intent.status, enabled, notes: notes.map(note => note.status), sale: sale && { status: sale.status, document: original?.status ?? null } })
  }

  /**
   * Reserva la nota de una devolución para una registrada a mano: el sistema ya no expedirá la suya. Va en la transacción
   * del registro. Primero cambia la obligación, que bloquea la fila, y luego comprueba la regla: falso obliga a revertir.
   */
  async claimExternalNote (refundId: string, reference: string, now: number, transaction: Transaction): Promise<boolean> {
    if (!await isInstalled(this.schema, transaction)) return true
    const reasons = [{ code: 'EXTERNAL_NOTE', message: 'La nota se registró a mano' }]
    const intent = await this.intent({ sourceKind: 'REFUND', sourceId: refundId }, transaction)

    // Sin obligación anotada (devolución anterior): se anota ya cerrada para que la conciliación no la cree.
    if (!intent) {
      const sale = await this.intent({ sourceKind: 'SALE', reference }, transaction)

      if (!sale) return true
      await FiscalIntentModel.schema(this.schema).bulkCreate([{
        id: randomUUID(), environment: sale.environment, sourceKind: 'REFUND', sourceId: refundId, reference: sale.reference, status: 'SKIPPED', docType: null, reasons: JSON.stringify(reasons),
        attempts: 0, nextAttemptAtMs: now, createdAtMs: now, updatedAtMs: now
      }], { transaction, ignoreDuplicates: true })

      return (await this.intent({ sourceKind: 'REFUND', sourceId: refundId }, transaction))?.status === 'SKIPPED'
    }
    if (intent.environment === 'TEST' || intent.status === 'SKIPPED') return true

    return await this.moveIntent(intent.id, intent.status, { status: 'SKIPPED', reasons }, now, transaction) && await this.manualNoteAllowed(intent, transaction)
  }

  async counts (now = Date.now()): Promise<Array<{ status: string, total: number }>> {
    const documents = await FiscalDocumentModel.schema(this.schema).count({ group: ['status'] }) as unknown as Array<{ status: string, count: number }>
    const intents = await FiscalIntentModel.schema(this.schema).count({ group: ['status'] }) as unknown as Array<{ status: string, count: number }>

    return [...documents.map(row => ({ status: `DOCUMENT_${row.status}`, total: Number(row.count) })), ...intents.map(row => ({ status: `INTENT_${row.status}`, total: Number(row.count) })), { status: 'DOCUMENT_UNSENT', total: await FiscalDocumentModel.schema(this.schema).count({ where: this.unsentFilter(now, ['READY']) }) }, { status: 'DELIVERY_FAILED', total: await this.failedDeliveries(now) }]
  }
}
