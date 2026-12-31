import { randomUUID } from 'node:crypto'

import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import {
 PaymentMethodState, PaymentMethodType, SequelizePaymentMethod
} from '@modules/payment_method/infrastructure/db/sequelize/models/sequelize-payment_method.model'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op, QueryTypes, type Transaction, UniqueConstraintError, type WhereOptions } from 'sequelize'

import {
 DEFAULT_SETTINGS, type ManualAccount, type WalletAccount, type WalletAttempt, type WalletCheckout, type WalletEvent, type WalletReceipt, type WalletSettings
} from '../domain/ports'
import {
 type AttemptStatus, CHECKOUT_INCIDENTS, POLLED_STATUSES, PROVIDER, requireWallet, SECONDARY_INCIDENTS
} from '../domain/wallet-payment'
import {
 WalletAccountModel, WalletAttemptModel, WalletCheckoutModel, WalletEventModel, WalletManualAccountModel, WalletReceiptModel, WalletSettingsModel
} from './db/sequelize/models/sequelize-wallet.models'
import { walletEnvironment } from './environment'

const ACCOUNT = ['id', 'provider', 'environment', 'version', 'status', 'payId', 'merchantCode', 'clientHint', 'sealed', 'verifiedAtMs', 'createdBy', 'createdAtMs', 'retiredAtMs']
const MANUAL = ['id', 'provider', 'version', 'status', 'payId', 'qrValue', 'qrName', 'holderName', 'businessName', 'phone', 'businessKey', 'verifiedBy', 'verifiedAtMs', 'createdBy', 'createdAtMs', 'retiredAtMs']
const SETTINGS = ['allowPartial', 'requireReference', 'showOnDisplay', 'voice', 'confirmBy', 'holdMinutes', 'advancePosting']
const CHECKOUT = ['id', 'saleReference', 'accountKey', 'mode', 'payId', 'status', 'commandHash', 'command', 'operator', 'openedBy', 'operatorId', 'sessionId', 'saleTotalMinor', 'walletTotalMinor', 'saleId', 'problem', 'settleFailures', 'nextSettleAtMs', 'createdAtMs', 'updatedAtMs']
const ATTEMPT = ['id', 'checkoutId', 'accountId', 'provider', 'environment', 'amountMinor', 'currency', 'status', 'reference', 'qrValue', 'transactionId', 'failures', 'failingSinceMs', 'lastCode', 'nextCheckAtMs', 'sealedPhone', 'reversalSentAtMs', 'createdAtMs', 'updatedAtMs']
const RECEIPT = ['id', 'checkoutId', 'attemptId', 'externalId', 'amountMinor', 'status', 'saleId', 'salePaymentId', 'confirmedAtMs', 'confirmedBy', 'sessionId']
const EVENT = ['id', 'checkoutId', 'attemptId', 'kind', 'detail', 'actorId', 'incident', 'resolvedAtMs', 'resolvedBy', 'resolution', 'atMs']

type Row = Record<string, unknown>
/** SQLite devuelve BIGINT como número y PostgreSQL como texto: importes a bigint, instantes a número. */
const read = <T>(row: Row | null): T | null => row && Object.fromEntries(Object.entries(row).map(([name, value]) =>
  [name, value === null ? null : name.endsWith('Minor') ? BigInt(value as string) : name.endsWith('Ms') ? Number(value) : name === 'incident' ? Boolean(value) : value])) as T
const many = <T>(rows: unknown): T[] => (rows as Row[]).map(row => read<T>(row) as T)
const write = (values: object): Row => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === 'bigint' ? value.toString() : value]))

export const isDuplicate = (error: unknown): boolean => error instanceof UniqueConstraintError || /unique constraint/i.test(error instanceof Error ? error.message : '')

export class WalletRepository {
  private readonly schema: string

  constructor (readonly storeId: string) { this.schema = getTenantName(storeId) }

  /** Misma cola de escritura que caja: en SQLite toma el turno de escritor desde el inicio. */
  async transaction<T> (work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return await new SequelizeCashRepository(this.storeId).transaction(async (_tx, transaction) => await work(transaction))
  }

  async activeAccount (transaction?: Transaction): Promise<WalletAccount | null> {
    return read(await WalletAccountModel.schema(this.schema).findOne({ where: { provider: PROVIDER, status: 'ACTIVE' }, attributes: ACCOUNT, raw: true, transaction }) as unknown as Row | null)
  }

  async account (id: string): Promise<WalletAccount | null> {
    return read(await WalletAccountModel.schema(this.schema).findOne({ where: { id }, attributes: ACCOUNT, raw: true }) as unknown as Row | null)
  }

  async replaceAccount (next: Omit<WalletAccount, 'id' | 'version' | 'status' | 'retiredAtMs'> | null, now: number, transaction: Transaction): Promise<void> {
    const model = WalletAccountModel.schema(this.schema)
    const latest = Number(await model.max('version', { transaction }) ?? 0)

    await model.update({ status: 'RETIRED', retiredAtMs: now }, { where: { provider: PROVIDER, status: 'ACTIVE' }, transaction })
    if (next) await model.bulkCreate([{ ...next, id: randomUUID(), version: latest + 1, status: 'ACTIVE', retiredAtMs: null }], { transaction })
  }

  /** QR fijo vigente, activo o en pausa. */
  async manualAccount (transaction?: Transaction): Promise<ManualAccount | null> {
    return read(await WalletManualAccountModel.schema(this.schema).findOne({ where: { provider: PROVIDER, status: ['ACTIVE', 'PAUSED'] }, attributes: MANUAL, raw: true, transaction }) as unknown as Row | null)
  }

  async replaceManualAccount (next: Omit<ManualAccount, 'id' | 'version' | 'retiredAtMs'> | null, now: number, transaction: Transaction): Promise<void> {
    const model = WalletManualAccountModel.schema(this.schema)
    const latest = Number(await model.max('version', { transaction }) ?? 0)

    await model.update({ status: 'RETIRED', retiredAtMs: now }, { where: { provider: PROVIDER, status: ['ACTIVE', 'PAUSED'] }, transaction })
    if (next) await model.bulkCreate([{ ...next, id: randomUUID(), version: latest + 1, retiredAtMs: null }], { transaction })
  }

  async setManualStatus (id: string, status: 'ACTIVE' | 'PAUSED', transaction: Transaction): Promise<boolean> {
    const [changed] = await WalletManualAccountModel.schema(this.schema).update({ status }, { where: { id, status: status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE' }, transaction })

    return changed === 1
  }

  async settings (transaction?: Transaction): Promise<WalletSettings> {
    const row = await WalletSettingsModel.schema(this.schema).findOne({ where: { id: 'STORE' }, attributes: SETTINGS, raw: true, transaction }) as unknown as WalletSettings | null

    if (!row) return DEFAULT_SETTINGS

    return { confirmBy: row.confirmBy, holdMinutes: Number(row.holdMinutes), allowPartial: Boolean(row.allowPartial), requireReference: Boolean(row.requireReference), showOnDisplay: Boolean(row.showOnDisplay), voice: Boolean(row.voice), advancePosting: Boolean(row.advancePosting) }
  }

  async saveSettings (settings: WalletSettings, updatedBy: string, now: number, transaction: Transaction): Promise<void> {
    await WalletSettingsModel.schema(this.schema).upsert({ ...settings, id: 'STORE', updatedBy, updatedAtMs: now }, { transaction })
  }

  /** Medios que solo se cobran con el QR del comercio. Una cuenta automática de un ambiente apagado no protege nada: nadie podría cobrar con ella. */
  async guardedMethods (transaction?: Transaction): Promise<string[]> {
    const [account, manual] = [await this.activeAccount(transaction), await this.manualAccount(transaction)]

    return [...(account && account.environment === walletEnvironment() ? [account.payId] : []), ...(manual?.status === 'ACTIVE' ? [manual.payId] : [])]
  }

  /** Un QR anterior de esta venta, o de la misma mesa o pedido con otra referencia, todavía puede pagarse o está en duda: no se puede dar por cobrada a mano. */
  async saleAwaitsProvider (saleReference: string, key: string | null, transaction?: Transaction): Promise<boolean> {
    const rows = await WalletCheckoutModel.schema(this.schema).findAll({ where: { mode: 'VERIFIED', [Op.or]: [{ saleReference }, ...(key === null ? [] : [{ accountKey: key, status: { [Op.ne]: 'COMPLETED' } }])] }, attributes: ['id'], raw: true, transaction }) as unknown as Array<{ id: string }>

    return rows.length > 0 && await WalletAttemptModel.schema(this.schema).count({ where: { checkoutId: rows.map(row => row.id), status: [...POLLED_STATUSES, 'REQUESTING', 'APPROVED'] }, transaction }) > 0
  }

  /**
   * Medio «Nequi» del comercio: reutiliza el activo o lo crea como billetera digital.
   * SQL: `financialKind` lo administra caja fuera del modelo Sequelize.
   */
  async ownMethod (transaction: Transaction): Promise<string> {
    const sequelize = SequelizePaymentMethod.sequelize!
    const table = sequelize.getDialect() === 'postgres' ? `"${this.schema}"."payment_methods"` : `"${this.schema}.payment_methods"`
    const active = await sequelize.query<{ payId: string, name: string, financialKind: string | null }>(
      `SELECT "payId", "name", "financialKind" FROM ${table} WHERE "state" = 'active' ORDER BY "payId"`, { transaction, type: QueryTypes.SELECT })
    const same = active.filter(method => String(method.name).replace(/\s+/g, '').toLowerCase() === 'nequi')
    const known = same.find(method => method.financialKind === 'DIGITAL_WALLET')

    if (known) return known.payId
    requireWallet(!same.length, 'WALLET_METHOD_INVALID', 'Ya tienes un medio «Nequi» activo con otra clasificación. Clasifícalo como billetera digital en Cajas y elígelo aquí.')
    const payId = randomUUID()

    await SequelizePaymentMethod.schema(this.schema).create({
      payId, name: 'Nequi', icon: 'IconWallet', type: PaymentMethodType.STATIC, paymentPriority: 7, state: PaymentMethodState.ACTIVE
    }, { transaction })
    await sequelize.query(`UPDATE ${table} SET "financialKind" = 'DIGITAL_WALLET' WHERE "payId" = :payId`, { transaction, replacements: { payId } })

    return payId
  }

  async checkout (id: string, transaction?: Transaction): Promise<WalletCheckout | null> {
    return read(await WalletCheckoutModel.schema(this.schema).findOne({ where: { id }, attributes: CHECKOUT, raw: true, transaction }) as unknown as Row | null)
  }

  /**
   * Turno del cobro: todo lo que decide sobre su dinero lo toma antes de leer intentos y recibos, siempre en ese orden. En SQLite ya
   * hay un solo escritor; en PostgreSQL dos transacciones leerían el mismo estado y las dos escribirían.
   */
  async lockCheckout (id: string, transaction: Transaction): Promise<WalletCheckout | null> {
    return read(await WalletCheckoutModel.schema(this.schema).findOne({ where: { id }, attributes: CHECKOUT, raw: true, transaction, lock: transaction.LOCK.UPDATE }) as unknown as Row | null)
  }

  async latestCheckout (saleReference: string, transaction?: Transaction): Promise<WalletCheckout | null> {
    return read(await WalletCheckoutModel.schema(this.schema).findOne({ where: { saleReference }, attributes: CHECKOUT, order: [['createdAtMs', 'DESC'], ['id', 'DESC']], raw: true, transaction }) as unknown as Row | null)
  }

  /** Cobro abierto de una mesa o un pedido en espera, con cualquier referencia de venta. */
  async openForAccount (key: string | null, transaction?: Transaction): Promise<WalletCheckout | null> {
    if (key === null) return null

    return read(await WalletCheckoutModel.schema(this.schema).findOne({ where: { accountKey: key, status: 'OPEN' }, attributes: CHECKOUT, raw: true, transaction }) as unknown as Row | null)
  }

  async insertCheckout (values: WalletCheckout, transaction: Transaction): Promise<void> {
    await WalletCheckoutModel.schema(this.schema).bulkCreate([write(values)], { transaction })
  }

  /** Cambia solo si sigue en `from`; true si lo cambió esta llamada. Al terminar se borra la orden guardada: trae datos del cliente y ya nadie la usa. */
  async moveCheckout (id: string, from: WalletCheckout['status'], values: Partial<WalletCheckout>, transaction?: Transaction): Promise<boolean> {
    const [changed] = await WalletCheckoutModel.schema(this.schema).update(write(values.status === 'COMPLETED' || values.status === 'CANCELLED' ? { ...values, command: '{}', operator: '{}' } : values), { where: { id, status: from }, transaction })

    return changed === 1
  }

  /**
   * Lo que falta resolver. Con `userId`, los cobros abiertos que esa persona abrió o registra; sin él (quien administra finanzas),
   * también los ya cerrados con dinero por decidir: un QR pagado tarde se reversa desde ahí.
   */
  async openCheckouts (limit: number, userId: string | null = null): Promise<WalletCheckout[]> {
    const pending = { status: ['OPEN', 'REVIEW'] }
    const where = userId === null ? { [Op.or]: [pending, { id: await this.incidentCheckouts(SECONDARY_INCIDENTS) }] } : { ...pending, [Op.or]: [{ openedBy: userId }, { operatorId: userId }] }

    return many(await WalletCheckoutModel.schema(this.schema).findAll({ where, attributes: CHECKOUT, order: [['createdAtMs', 'DESC']], limit, raw: true }))
  }

  /** Cobros con alguna incidencia abierta que no sea de estos motivos. */
  private async incidentCheckouts (except: readonly string[]): Promise<string[]> {
    const rows = await WalletEventModel.schema(this.schema).findAll({ where: { incident: true, resolvedAtMs: null, checkoutId: { [Op.not]: null }, kind: { [Op.notIn]: [...except] } }, attributes: ['checkoutId'], group: ['checkoutId'], raw: true }) as unknown as Array<{ checkoutId: string }>

    return rows.map(row => row.checkoutId)
  }

  /** En revisión, sin dinero retenido ni incidencia de un intento: candidatos a cerrarse. */
  async clearableCheckouts (): Promise<string[]> {
    const rows = await WalletCheckoutModel.schema(this.schema).findAll({ where: { status: 'REVIEW' }, attributes: ['id'], raw: true }) as unknown as Array<{ id: string }>

    if (!rows.length) return []
    const busy = new Set([
      ...await this.incidentCheckouts(CHECKOUT_INCIDENTS),
      ...(await this.receipts(rows.map(row => row.id))).filter(receipt => receipt.status === 'HELD' || receipt.status === 'REVIEW').map(receipt => receipt.checkoutId)
    ])

    return rows.map(row => row.id).filter(id => !busy.has(id))
  }

  async dueSettlements (now: number, limit: number): Promise<string[]> {
    const rows = await WalletCheckoutModel.schema(this.schema).findAll({ where: { status: 'OPEN', nextSettleAtMs: { [Op.lte]: now } }, attributes: ['id'], order: [['nextSettleAtMs', 'ASC']], limit, raw: true }) as unknown as Array<{ id: string }>

    return rows.map(row => row.id)
  }

  /** Cobros abiertos sin venta por registrar que no se tocan desde `before`: el inventario que apartan ya no se justifica. */
  async idleCheckouts (before: number, limit: number): Promise<string[]> {
    // Los que conservan un abono y ya avisaron no ocupan el cupo de los demás.
    const warned = await WalletEventModel.schema(this.schema).findAll({ where: { kind: 'PARTIAL_STALE', checkoutId: { [Op.not]: null } }, attributes: ['checkoutId'], group: ['checkoutId'], raw: true }) as unknown as Array<{ checkoutId: string }>
    const rows = await WalletCheckoutModel.schema(this.schema).findAll({ where: { status: 'OPEN', nextSettleAtMs: null, updatedAtMs: { [Op.lte]: before }, id: { [Op.notIn]: warned.map(row => row.checkoutId) } }, attributes: ['id'], order: [['updatedAtMs', 'ASC']], limit, raw: true }) as unknown as Array<{ id: string }>

    return rows.map(row => row.id)
  }

  async attempt (id: string, transaction?: Transaction): Promise<WalletAttempt | null> {
    return read(await WalletAttemptModel.schema(this.schema).findOne({ where: { id }, attributes: ATTEMPT, raw: true, transaction }) as unknown as Row | null)
  }

  async attempts (checkoutIds: string[], transaction?: Transaction): Promise<WalletAttempt[]> {
    return checkoutIds.length ? many(await WalletAttemptModel.schema(this.schema).findAll({ where: { checkoutId: checkoutIds }, attributes: ATTEMPT, order: [['createdAtMs', 'ASC'], ['id', 'ASC']], raw: true, transaction })) : []
  }

  async insertAttempt (values: WalletAttempt, transaction: Transaction): Promise<void> {
    await WalletAttemptModel.schema(this.schema).bulkCreate([write(values)], { transaction })
  }

  async moveAttempt (id: string, from: readonly AttemptStatus[], values: Partial<WalletAttempt>, transaction?: Transaction, extra: WhereOptions = {}): Promise<boolean> {
    const [changed] = await WalletAttemptModel.schema(this.schema).update(write(values), { where: { id, status: [...from], ...extra as object }, transaction })

    return changed === 1
  }

  /** Reserva la próxima consulta: varias pantallas y el proceso de fondo no preguntan dos veces a la vez. */
  async leaseCheck (id: string, now: number, untilMs: number): Promise<boolean> {
    return await this.moveAttempt(id, POLLED_STATUSES, { nextCheckAtMs: untilMs }, undefined, { nextCheckAtMs: { [Op.lte]: now } })
  }

  /** Consulta que pide una persona: no espera su turno, pero deja una separación mínima desde la última respuesta o petición. */
  async leaseManualCheck (id: string, now: number, spacingMs: number, untilMs: number): Promise<boolean> {
    return await this.moveAttempt(id, POLLED_STATUSES, { nextCheckAtMs: untilMs, updatedAtMs: now }, undefined, { [Op.or]: [{ nextCheckAtMs: { [Op.lte]: now } }, { updatedAtMs: { [Op.lte]: now - spacingMs } }] })
  }

  async dueAttempts (now: number, limit: number): Promise<string[]> {
    const rows = await WalletAttemptModel.schema(this.schema).findAll({ where: { status: [...POLLED_STATUSES, 'REQUESTING'], nextCheckAtMs: { [Op.lte]: now } }, attributes: ['id'], order: [['nextCheckAtMs', 'ASC']], limit, raw: true }) as unknown as Array<{ id: string }>

    return rows.map(row => row.id)
  }

  /** Próxima tarea del comercio; null si no hay nada vivo. */
  async nextDueMs (): Promise<number | null> {
    const [attempt, checkout] = await Promise.all([
      WalletAttemptModel.schema(this.schema).min('nextCheckAtMs', { where: { status: [...POLLED_STATUSES, 'REQUESTING'] } }),
      WalletCheckoutModel.schema(this.schema).min('nextSettleAtMs', { where: { status: 'OPEN' } })
    ])
    const due = [attempt, checkout].filter(value => value !== null && value !== undefined).map(Number)

    return due.length ? Math.min(...due) : null
  }

  async receipts (checkoutIds: string[], transaction?: Transaction): Promise<WalletReceipt[]> {
    return checkoutIds.length ? many(await WalletReceiptModel.schema(this.schema).findAll({ where: { checkoutId: checkoutIds }, attributes: RECEIPT, order: [['confirmedAtMs', 'ASC']], raw: true, transaction })) : []
  }

  async receiptExists (merchantCode: string, environment: string, externalId: string, transaction: Transaction): Promise<boolean> {
    return await WalletReceiptModel.schema(this.schema).count({ where: { provider: PROVIDER, environment, merchantCode, externalId }, transaction }) > 0
  }

  /** Alguna de estas referencias ya acreditó un pago electrónico. */
  async referencesUsed (references: string[], transaction: Transaction): Promise<boolean> {
    return references.length > 0 && await WalletReceiptModel.schema(this.schema).count({ where: { externalId: references }, transaction }) > 0
  }

  /** Alguna de estas ventas se pagó con dinero confirmado por el proveedor. */
  async salesCollected (saleIds: string[], transaction: Transaction): Promise<boolean> {
    return await WalletReceiptModel.schema(this.schema).count({ where: { saleId: saleIds, status: 'APPLIED' }, transaction }) > 0
  }

  /**
   * La referencia ya respalda un cobro registrado con ese medio antes de activar el QR.
   * SQL: `sale_payments` lo administra caja con su propio puerto; el índice parcial lo crea la migración.
   */
  async paymentReferenceUsed (payId: string, references: string[], transaction: Transaction): Promise<boolean> {
    const cash = new SequelizeCashRepository(this.storeId).bind(transaction)
    const rows = await cash.query(`SELECT 1 AS "found" FROM ${cash.table('sale_payments')} WHERE "externalReference" IN (:references) AND "payId" = :payId AND "direction" = 'COLLECTION' AND "status" = 'CONFIRMED' LIMIT 1`, { references, payId })

    return rows.length > 0
  }

  /** El medio es el de un QR activo o el de un cobro abierto. */
  async methodInUse (payId: string, transaction: Transaction): Promise<boolean> {
    return (await this.guardedMethods(transaction)).includes(payId) || await WalletCheckoutModel.schema(this.schema).count({ where: { status: 'OPEN', payId }, transaction }) > 0
  }

  async insertReceipt (values: WalletReceipt & { environment: string, merchantCode: string }, transaction: Transaction): Promise<void> {
    await WalletReceiptModel.schema(this.schema).bulkCreate([{ ...write(values), provider: PROVIDER, updatedAtMs: values.confirmedAtMs }], { transaction })
  }

  async moveReceipts (where: { checkoutId?: string, attemptId?: string | string[] }, from: WalletReceipt['status'], values: Partial<WalletReceipt>, now: number, transaction: Transaction): Promise<number> {
    const [changed] = await WalletReceiptModel.schema(this.schema).update({ ...write(values), updatedAtMs: now }, { where: { ...where, status: from }, transaction })

    return changed
  }

  async receiptIds (where: { checkoutId?: string, attemptId?: string | string[] }, status: WalletReceipt['status'], transaction: Transaction): Promise<string[]> {
    const rows = await WalletReceiptModel.schema(this.schema).findAll({ where: { ...where, status }, attributes: ['id'], raw: true, transaction }) as unknown as Array<{ id: string }>

    return rows.map(row => row.id)
  }

  async log (event: Pick<WalletEvent, 'kind' | 'actorId' | 'atMs'> & Partial<WalletEvent>, transaction?: Transaction): Promise<void> {
    await WalletEventModel.schema(this.schema).bulkCreate([{ checkoutId: null, attemptId: null, detail: null, incident: false, resolvedAtMs: null, resolvedBy: null, resolution: null, ...event, id: randomUUID() }], { transaction })
  }

  /** Una incidencia abierta por motivo e intento: repetir la consulta no llena la bandeja. */
  async raise (event: Pick<WalletEvent, 'kind' | 'actorId' | 'atMs'> & Partial<WalletEvent>, transaction?: Transaction): Promise<void> {
    const open = await WalletEventModel.schema(this.schema).count({ where: { kind: event.kind, checkoutId: event.checkoutId ?? null, attemptId: event.attemptId ?? null, incident: true, resolvedAtMs: null }, transaction })

    if (!open) await this.log({ ...event, incident: true }, transaction)
  }

  /** Incidencias de un intento, abiertas o cerradas: `byPerson`, las que cerró alguien. */
  async incidentExists ({ attemptId, kinds, detail, sinceMs, open, byPerson }: { attemptId: string, kinds: readonly string[], detail?: string, sinceMs?: number, open?: boolean, byPerson?: boolean }, transaction?: Transaction): Promise<boolean> {
    return await WalletEventModel.schema(this.schema).count({
      where: {
        attemptId, incident: true, kind: [...kinds], ...(detail === undefined ? {} : { detail }), ...(sinceMs === undefined ? {} : { atMs: { [Op.gte]: sinceMs } }),
        ...(open ? { resolvedAtMs: null } : {}), ...(byPerson ? { resolvedBy: { [Op.and]: [{ [Op.not]: null }, { [Op.ne]: 'system' }] } } : {})
      }, transaction
    }) > 0
  }

  async everRaised (checkoutId: string, kind: string): Promise<boolean> {
    return await WalletEventModel.schema(this.schema).count({ where: { checkoutId, kind, incident: true } }) > 0
  }

  async openIncidentKinds (attemptId: string, transaction: Transaction): Promise<string[]> {
    const rows = await WalletEventModel.schema(this.schema).findAll({ where: { attemptId, incident: true, resolvedAtMs: null }, attributes: ['kind'], raw: true, transaction }) as unknown as Array<{ kind: string }>

    return rows.map(row => row.kind)
  }

  async incidents (limit: number): Promise<WalletEvent[]> {
    return many(await WalletEventModel.schema(this.schema).findAll({ where: { incident: true, resolvedAtMs: null }, attributes: EVENT, order: [['atMs', 'DESC']], limit, raw: true }))
  }

  async event (id: string, transaction: Transaction): Promise<WalletEvent | null> {
    return read(await WalletEventModel.schema(this.schema).findOne({ where: { id }, attributes: EVENT, raw: true, transaction }) as unknown as Row | null)
  }

  async events (checkoutId: string): Promise<WalletEvent[]> {
    return many(await WalletEventModel.schema(this.schema).findAll({ where: { checkoutId }, attributes: EVENT, order: [['atMs', 'ASC']], limit: 200, raw: true }))
  }

  async resolveEvents (where: { id?: string, checkoutId?: string, attemptId?: string | null, kind?: string[] }, by: string, resolution: string, now: number, transaction?: Transaction): Promise<number> {
    const [changed] = await WalletEventModel.schema(this.schema).update({ resolvedAtMs: now, resolvedBy: by, resolution }, { where: { ...where, incident: true, resolvedAtMs: null }, transaction })

    return changed
  }

  async unresolved (checkoutId: string, transaction: Transaction): Promise<number> {
    return await WalletEventModel.schema(this.schema).count({ where: { checkoutId, incident: true, resolvedAtMs: null }, transaction })
  }
}
