import { randomUUID } from 'node:crypto'

import { formatMinor } from 'exact-cart-totals'
import { postEntry } from '@modules/accounting/application/ledger'
import { type Actor, explainedByCorrections, find, fingerprint, insert, lockSession, normalize, now, postMovement } from '@modules/cash_management/application/use-cases/cash-operations'
import { AuthorizeSalePaymentUseCase } from '@modules/cash_management/application/use-cases/session-payment-policy.use-cases'
import type { CashMovement, CashRegister, CashSession } from '@modules/cash_management/domain/entities/cash.entity'
import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { asMinor, decimalMinor } from '@modules/cash_management/domain/services/cash-money'
import { PaymentPolicyError } from '@modules/cash_management/domain/session-payment-policy'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { SequelizeFinancialMethodReader } from '@modules/cash_management/infrastructure/repositories/sequelize-financial-method.reader'
import { SequelizeSessionPaymentPolicyRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-session-payment-policy.repository'
import { scheduleFiscal } from '@modules/electronic_invoicing/infrastructure/fiscal-schedule'
import { isInstalled } from '@modules/electronic_invoicing/infrastructure/repositories/record-intent'
import { divHalfUp } from '@modules/inventory_valuation/domain/valuation'
import { createSaleCostStore } from '@modules/inventory_valuation/infrastructure/persistence/create-sale-cost-store'
import { partitionRouter } from '@modules/partitioning/main/partition-catalog'
import { PAYMENT_KINDS, type SalePayment } from '@modules/payments/domain/entities/sale-payment.entity'
import { SequelizeRecipeRepository } from '@modules/recipes/infrastructure/recipe.repository'
import { SqlRefundUnit } from '@modules/sales_refunds/infrastructure/repositories/sequelize-sale-refunds.repository'
import type { RegisterSaleCommand } from '@modules/status_order/application/register-sale/register-sale.ports'
import { SaleHistoryReader } from '@modules/status_order/infrastructure/persistence/sale-history.reader'
import { SequelizeSalePricingRepository } from '@modules/status_order/infrastructure/repositories/sequelize-sale-pricing.repository'
import { RegisterSaleFactory } from '@modules/status_order/main/factories/register-sale.factory'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import { resolveLineTax } from '@modules/taxes/domain/resolve-line-tax'
import { soldLineTax, toEngineTax } from '@modules/taxes/domain/sale-tax-snapshot'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { walletFacts } from '@modules/wallet_payments/infrastructure/sale-gate'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { sequelizeSqlPort, type SqlPort } from '@shared/infrastructure/persistence/partitioning'
import { getTenantName } from '@shared/utils/tenant.utils'
import type { Transaction } from 'sequelize'

import {
 type CatalogLine, type CatalogStatus, type CorrectionsRepository, type CorrectionWork, type NewVersion, type PaymentMethod, type SoldSale, unitKey, type UnitRef
} from '../../domain/correction-work'
import {
 type AddedLineDraft, CorrectionError, type CorrectionStatus, ensure, type SaleCorrection
} from '../../domain/sale-correction'
import type { CostRow } from '../../domain/sale-costs'

type Row = Record<string, unknown>
const TABLE = 'sale_corrections'
const FINAL_VERSIONS = 100
const DATES = ['requestedAt', 'approvedAt', 'approvalExpiresAt', 'rejectedAt', 'appliedAt'] as const
const text = (value: unknown): string | null => value == null ? null : String(value)
const minorOf = (value: unknown): bigint => decimalMinor(String(value ?? '0'))
const toCorrection = (row: Row): SaleCorrection => ({
  ...row, draft: JSON.parse(String(row.draft)), quote: JSON.parse(String(row.quote)), cashDeltaMinor: text(row.cashDeltaMinor), countExplainedMinor: text(row.countExplainedMinor),
  ...Object.fromEntries(DATES.map(key => [key, row[key] == null ? null : new Date(String(row[key])).toISOString()]))
}) as unknown as SaleCorrection

/** Error interno: revierte el ensayo y devuelve su resultado. */
class Rehearsed<T> extends Error { constructor (readonly value: T) { super('REHEARSED') } }

class SqlCorrectionWork implements CorrectionWork {
  readonly refunds: SqlRefundUnit

  /** Se registró una versión nueva: descontó inventario. */
  registered = false

  private readonly recipesRead = new Map<string, ReturnType<SequelizeRecipeRepository['explode']>>()

  private readonly transaction: Transaction

  private readonly sql: SqlPort

  constructor (private readonly tx: TransactionPort, private readonly store: string, private readonly cash: SequelizeCashRepository) {
    this.refunds = new SqlRefundUnit(tx, store)
    this.transaction = tx.transaction as Transaction
    this.sql = sequelizeSqlPort(store, this.transaction)
  }

  private get recipes () { return new SequelizeRecipeRepository(this.store) }

  private get pricing () { return new SequelizeSalePricingRepository(this.store) }

  private async one (where: string, params: Row): Promise<SaleCorrection | null> {
    const [row] = await this.tx.query<Row>(`SELECT * FROM ${this.tx.table(TABLE)} WHERE "idStore"=:store AND ${where} LIMIT 1`, { ...params, store: this.store })

    return row ? toCorrection(row) : null
  }

  async get (id: string) { return await this.one('"id"=:id', { id }) }

  async findByKey (key: string) { return await this.one('"idempotencyKey"=:key', { key }) }

  async openOf (saleId: string) { return await this.one('"saleId"=:saleId AND "status" IN (\'REQUESTED\',\'APPROVED\')', { saleId }) }

  /** SQLite ya serializa a quien escribe (BEGIN IMMEDIATE); en PostgreSQL se bloquea la fila sin tocarla. */
  async lock (id: string) {
    if (this.sql.dialect === 'postgres') await this.tx.query(`SELECT "id" FROM ${this.tx.table(TABLE)} WHERE "id"=:id AND "idStore"=:store FOR UPDATE`, { id, store: this.store })

    return await this.get(id)
  }

  async list ({ saleReference, status, open, requestedBy, limit }: Parameters<CorrectionWork['list']>[0]) {
    const where = ['"idStore"=:store', saleReference ? '"saleReference"=:saleReference' : '', status ? '"status"=:status' : '', open == null ? '' : `"status" ${open ? '' : 'NOT '}IN ('REQUESTED','APPROVED')`, requestedBy ? '"requestedBy"=:requestedBy' : ''].filter(Boolean).join(' AND ')
    const rows = await this.tx.query<Row>(`SELECT * FROM ${this.tx.table(TABLE)} WHERE ${where} ORDER BY "requestedAt" DESC,"id" DESC LIMIT :limit`, { store: this.store, saleReference, status, requestedBy, limit })

    return rows.map(toCorrection)
  }

  async insert (correction: SaleCorrection): Promise<void> {
    await insert(this.tx, TABLE, { ...correction, draft: JSON.stringify(correction.draft), quote: JSON.stringify(correction.quote) } as unknown as Row)
    this.tx.markCashChanged?.('SALES')
  }

  async transition (id: string, from: readonly CorrectionStatus[], patch: Partial<SaleCorrection>): Promise<boolean> {
    const current = await this.lock(id)

    if (!current || !from.includes(current.status)) return false
    const columns = Object.keys(patch)

    await this.tx.exec(`UPDATE ${this.tx.table(TABLE)} SET ${columns.map(column => `"${column}"=:${column}`).join(',')} WHERE "id"=:pk AND "idStore"=:store AND "status" IN (:from)`,
      { ...patch, pk: id, store: this.store, from: [...from] } as Row)
    this.tx.markCashChanged?.('SALES')

    return (await this.get(id))?.status === (patch.status ?? current.status)
  }

  async record (correctionId: string, event: CorrectionStatus, actorId: string, detail?: Row): Promise<void> {
    await insert(this.tx, 'sale_correction_events', { id: randomUUID(), idStore: this.store, correctionId, event, actorId, detail: detail ? JSON.stringify(detail) : null, occurredAt: now() })
  }

  async versions (saleId: string): Promise<SaleCorrection[]> {
    const chain: SaleCorrection[] = []
    let current: string | null = saleId
    const applied = '"status"=\'APPLIED\''

    for (let hops = 0; current && hops < FINAL_VERSIONS; hops++) {
      const previous = await this.one(`"resultSaleId"=:id AND ${applied}`, { id: current })

      if (!previous) break
      current = previous.saleId
    }
    // Desde la primera versión hacia adelante: así entran también los cambios de medio de las anteriores.
    for (let hops = 0; current && hops < FINAL_VERSIONS; hops++) {
      const own = (await this.tx.query<Row>(`SELECT * FROM ${this.tx.table(TABLE)} WHERE "idStore"=:store AND "saleId"=:id AND ${applied} ORDER BY "appliedAt","id" LIMIT 200`, { store: this.store, id: current })).map(toCorrection)

      chain.push(...own)
      current = own.find(correction => correction.kind === 'CONTENT')?.resultSaleId ?? null
    }

    return chain
  }

  // ---------------------------------------------------------------- Venta

  async sale (reference: string): Promise<SoldSale | null> {
    const reader = new SaleHistoryReader(this.store)
    const location = await reader.locate(this.sql, { pCodeRef: reference })

    if (!location) return null
    const header = await reader.header(this.sql, { saleId: location.saleId })
    const [status] = await this.tx.query<{ state: number | string }>(`SELECT "state" FROM ${this.tx.table('order_status_types')} WHERE "idStatus"=:id`, { id: header?.idStatus ?? null })

    if (!header || Number(status?.state) !== 4 || header.netTotal == null) return null
    const rows = await reader.lines(this.sql, location)

    return {
      saleId: location.saleId, reference: location.pCodeRef, createdAt: header.createdAt as Date, clientId: text(header.id), netMinor: minorOf(header.netTotal), discountMinor: minorOf(header.discountAmount),
      taxMinor: minorOf(header.taxIncludedTotal) + minorOf(header.taxAddedTotal),
      discount: header.discountType ? { type: header.discountType as 'PERCENT' | 'AMOUNT', value: Number(header.discountValue) } : null,
      lines: rows.map(row => {
        const product = row.products as Row
        const extras = (product.dataExtra as Row[]).map(extra => ({ extraId: String(extra.originalExPid), name: String(extra.extraName), quantity: Number(extra.quantity), unitPrice: Number(extra.extraPrice) }))

        return {
          lineId: String(row.shoppingCartId), productId: String(product.optionalProductId), name: String(product.pName), reference: text(product.pCode), barcode: text(product.ProBarCode), quantity: Number(row.cantProducts), free: row.free === true, comments: text(row.comments), extras,
          terms: { unitPrice: Number(product.ProPrice), tax: soldLineTax(product), taxSource: text(product.taxSource), eaId: text(product.eaId), extraPrices: new Map(extras.map(extra => [extra.extraId, extra.unitPrice])) },
          optionals: (product.dataOptional as Row[]).map(option => ({
            pId: String(product.optionalProductId), opExPid: String(option.originalExtraId), code: String(option.code || option.originalExtraId), OptionalProName: String(option.OptionalProName), state: 1,
            required: Number(option.required ?? 0), numbersOptionalOnly: Number(option.numbersOptionalOnly ?? 0), numbersOptionalMin: Number(option.numbersOptionalMin ?? 0),
            ExtProductFoodsSubOptionalAll: (option.ExtProductFoodsSubOptionalAll as Row[]).map(choice => ({
              pId: String(product.optionalProductId), idStore: this.store, opExPid: String(option.originalExtraId), opSubExPid: String(choice.optionalSubExtraId), OptionalSubProName: String(choice.OptionalSubProName),
              exCodeOptionExtra: String(choice.exCodeOptionExtra), exCode: String(choice.exCode), state: 1
            }))
          }))
        }
      })
    }
  }

  async referenceTaken (reference: string): Promise<boolean> { return await new SaleHistoryReader(this.store).locate(this.sql, { pCodeRef: reference }) !== null }

  async hasActiveCancellation (saleId: string): Promise<boolean> {
    const probe = { dialect: this.sql.dialect, schema: getTenantName(this.store), query: async (sql: string, params: Row) => await this.tx.query(sql, params) }

    if (!await tableHasColumns(probe as never, 'sale_cancellation_operations', ['phase'])) return false

    return (await this.tx.query(`SELECT "id" FROM ${this.tx.table('sale_cancellation_operations')} WHERE "idStore"=:store AND "saleId"=:saleId AND "phase"<>'WITHDRAWN' LIMIT 1`, { store: this.store, saleId })).length > 0
  }

  async hasFiscalDocument (reference: string): Promise<boolean> {
    if (!await isInstalled(getTenantName(this.store), this.transaction)) return false

    return (await this.tx.query(`SELECT "id" FROM ${this.tx.table('fiscal_intents')} WHERE "sourceKind"='SALE' AND "reference"=:reference AND "status"<>'SKIPPED' LIMIT 1`, { reference })).length > 0
  }

  async payments (saleId: string): Promise<SalePayment[]> {
    return (await this.tx.query<SalePayment>(`SELECT * FROM ${this.tx.table('sale_payments')} WHERE "idStore"=:store AND "saleId"=:saleId ORDER BY "createdAt","id" LIMIT 1001`, { store: this.store, saleId })).map(normalize)
  }

  async methods (): Promise<PaymentMethod[]> {
    const rows = await this.tx.query<Row>(`SELECT "payId","name","icon","financialKind" FROM ${this.tx.table('payment_methods')} WHERE "state"='active' ORDER BY "name","payId" LIMIT 100`)

    return rows.filter(row => row.financialKind !== 'UNKNOWN' && PAYMENT_KINDS.includes(row.financialKind as never)).map(row => ({ payId: String(row.payId), name: String(row.name), kind: row.financialKind as PaymentMethod['kind'], icon: row.icon ? String(row.icon) : null }))
  }

  async method (payId: string): Promise<PaymentMethod | null> { return (await this.methods()).find(method => method.payId === payId) ?? null }

  /** Solo la etiqueta del medio en la cabecera; importes, impuestos y fecha de la venta no se tocan. */
  async setSaleMethod (saleId: string, payId: string): Promise<void> {
    const location = await new SaleHistoryReader(this.store).locate(this.sql, { saleId })

    ensure(location, 'CORRECTION_SALE_NOT_FOUND', 'No encontramos esa venta')
    await this.sql.exec(`UPDATE ${String(await partitionRouter.forKey(this.sql, 'sale', location.partitionKey))} SET "payId"=:payId WHERE "saleNo"=:saleNo`, { payId, saleNo: location.saleNo })
  }

  // ---------------------------------------------------------------- Caja

  async session (id: string, lock = false): Promise<CashSession | null> {
    const session = await find<CashSession>(this.tx, 'cash_sessions', this.store, 'id', id)

    if (!session) return null

    return lock ? await lockSession(this.tx, this.store, id) : normalize(session)
  }

  async personName (userId: string): Promise<string> {
    const user = await models.User.schema('public').findOne({ attributes: ['name'], where: { id: userId }, raw: true }) as unknown as { name: string | null } | null

    return user?.name?.trim() || 'su cajero'
  }

  async registerName (registerId: string): Promise<string> {
    return (await find<CashRegister>(this.tx, 'cash_registers', this.store, 'id', registerId))?.name ?? 'Caja'
  }

  async methodRejection (sessionId: string, payId: string): Promise<string | null> {
    const authorizer = new AuthorizeSalePaymentUseCase(new SequelizeSessionPaymentPolicyRepository(this.store, this.cash), new SequelizeFinancialMethodReader(this.store, this.cash))

    try {
      await authorizer.execute({ storeId: this.store, sessionId, payId, transaction: this.tx })

      return null
    } catch (error) {
      if (error instanceof PaymentPolicyError) return error.message
      throw error
    }
  }

  async saleMovement (paymentId: string): Promise<CashMovement | null> {
    const movement = await find<CashMovement>(this.tx, 'cash_movements', this.store, 'paymentId', paymentId)

    return movement ? normalize(movement) : null
  }

  async countExplained (sessionId: string): Promise<bigint> { return await explainedByCorrections(this.tx, this.store, sessionId) }

  async walletFacts (query: Parameters<CorrectionWork['walletFacts']>[0]) { return await walletFacts(this.store, query, this.transaction) }

  async proofUses (externalReference: string, exceptSaleId: string): Promise<number> {
    const [row] = await this.tx.query<{ n: number | string }>(`SELECT COUNT(DISTINCT "saleId") AS "n" FROM ${this.tx.table('sale_payments')} WHERE "idStore"=:store AND "externalReference"=:externalReference AND "saleId"<>:exceptSaleId AND "status"='CONFIRMED'`,
      { store: this.store, externalReference, exceptSaleId })

    return Number(row?.n ?? 0)
  }

  async replacePayment (previous: SalePayment, next: SalePayment): Promise<void> {
    await this.tx.exec(`UPDATE ${this.tx.table('sale_payments')} SET "status"='CANCELLED',"policySnapshot"=:policy WHERE "id"=:id AND "idStore"=:store AND "status"='CONFIRMED'`,
      { id: previous.id, store: this.store, policy: previous.policySnapshot })
    const saved = await find<SalePayment>(this.tx, 'sale_payments', this.store, 'id', previous.id)

    ensure(saved?.status === 'CANCELLED', 'CORRECTION_CHANGED', 'El cobro de esta venta cambió. Vuelve a intentarlo')
    await insert(this.tx, 'sale_payments', next as unknown as Row)
    this.tx.markCashChanged?.('SESSION', 'PAYMENTS', 'SALES')
  }

  async moveCash (session: CashSession, actor: Actor, movement: Parameters<CorrectionWork['moveCash']>[2]): Promise<void> {
    const { type, direction, amountMinor, paymentId, originalMovementId, reason, reference, key } = movement

    await postMovement(this.tx, session, actor, { type, direction, amountMinor: asMinor(amountMinor), idempotencyKey: key, reason, reference, paymentId: paymentId ?? null, originalMovementId: originalMovementId ?? null },
      fingerprint({ key, amount: amountMinor.toString() }))
  }

  async post (entry: Parameters<CorrectionWork['post']>[0]): Promise<void> { await postEntry(this.tx, this.store, entry) }

  // ---------------------------------------------------------------- Contenido

  /** Mismas reglas de precio e impuesto con las que se cobra una venta nueva. */
  async catalogLine (line: AddedLineDraft): Promise<CatalogLine> {
    const product = await this.pricing.getProduct(line.productId, this.transaction)
    const at = new Date()
    const store = await loadTaxProfile(this.store, undefined, at)
    const configured = { taxCode: product.taxCode, priceIncludesTax: product.priceIncludesTax, vat: product.vat as never }
    const classified = resolveLineTax({ product: configured, category: product.category, store, at })
    const resolved = classified ?? (store.taxEnabled ? resolveLineTax({ product: { ...configured, taxCode: 'NO_GRAVADO' }, store, at }) : null)

    return {
      name: product.name ?? 'Producto', extras: await this.catalogExtras(line.productId, line.extras),
      terms: { unitPrice: product.unitPrice, tax: resolved ? toEngineTax(resolved) : null, taxSource: resolved?.source ?? null, eaId: product.category?.eaId ?? null, extraPrices: new Map() }
    }
  }

  async catalogExtras (productId: string, extras: Array<{ extraId: string, quantity: number }>): Promise<CatalogLine['extras']> {
    return (await this.pricing.getExtras(productId, extras.map(extra => ({ exPid: extra.extraId, quantity: extra.quantity })), this.transaction))
      .map(extra => ({ extraId: extra.exPid, name: extra.extraName, quantity: extra.quantity, unitPrice: extra.extraPrice }))
  }

  /** La receta de un plato no cambia dentro de la transacción (queda bloqueada al leerla): se consulta una sola vez. */
  async ingredients (productId: string, quantity: number) {
    let recipe = this.recipesRead.get(productId)

    if (!recipe) {
      recipe = this.recipes.explode(productId, 1, this.transaction)
      this.recipesRead.set(productId, recipe)
    }

    return (await recipe)?.map(row => ({ ingredientId: row.ingredientId, name: row.ingredientName, quantity: row.qty * quantity })) ?? null
  }

  async lockCatalog (productIds: readonly string[], extraIds: readonly string[]): Promise<void> {
    await this.pricing.lockProducts([...productIds].sort(), this.transaction)
    await this.pricing.lockExtras([...extraIds].sort(), this.transaction)
  }

  async stock (units: readonly UnitRef[]): Promise<Map<string, number>> {
    const found = new Map<string, number>()

    for (const [type, table, pk] of [['PRODUCT', 'product_models', 'pId'], ['EXTRA', 'products_extras', 'exPid']] as const) {
      const ids = units.filter(unit => unit.unitType === type).map(unit => unit.unitId)

      if (!ids.length) continue
      for (const row of await this.tx.query<Row>(`SELECT "${pk}" AS "id","stock","manageStock" FROM ${this.tx.table(table)} WHERE "idStore"=:store AND "${pk}" IN (:ids)`, { store: this.store, ids })) {
        if ([true, 1, '1', 'true'].includes(row.manageStock as never)) found.set(`${type}:${String(row.id)}`, Number(row.stock))
      }
    }

    return found
  }

  async catalogStatus (units: readonly UnitRef[]): Promise<Map<string, CatalogStatus>> {
    const idsOf = (type: UnitRef['unitType']) => [...new Set(units.filter(unit => unit.unitType === type).map(unit => unit.unitId))]
    const found = new Map<string, CatalogStatus>()
    const products = idsOf('PRODUCT')
    const extras = idsOf('EXTRA')
    const options = { transaction: this.transaction, raw: true } as const

    if (products.length) {
      const rows = await models.Product.schema(getTenantName(this.store)).findAll({ attributes: ['pId', 'pState', 'ProImage'], where: { pId: products }, ...options }) as unknown as Row[]

      for (const row of rows) found.set(unitKey({ unitType: 'PRODUCT', unitId: String(row.pId) }), { state: Number(row.pState), image: text(row.ProImage), productId: String(row.pId) })
    }
    if (extras.length) {
      const rows = await models.ProductExtra.schema(getTenantName(this.store)).findAll({ attributes: ['exPid', 'pId', 'exState', 'extraImage'], where: { exPid: extras }, ...options }) as unknown as Row[]

      for (const row of rows) found.set(unitKey({ unitType: 'EXTRA', unitId: String(row.exPid) }), { state: Number(row.exState), image: text(row.extraImage), productId: String(row.pId) })
    }

    return found
  }

  async costRows (saleId: string): Promise<CostRow[] | null> {
    const costs = createSaleCostStore(this.store, this.transaction)

    return await costs.ready() ? await costs.rowsOf(saleId) : null
  }

  async registerVersion (version: NewVersion): Promise<{ saleId: string }> {
    const { reference, method, lines } = version
    const cart = `C-${reference}`.slice(0, 100)
    const cash = method.kind === 'CASH'
    const command = {
      id: version.clientId, pCodeRef: reference, shoppingCartRefCode: cart, payId: method.payId, cashSessionId: version.sessionId, change: 0, tip: 0, valueDelivery: 0, discount: version.discount,
      totalProductsPrice: Number(formatMinor(version.netMinor)),
      input: lines.map((line, index) => ({
        pId: line.productId, shoppingCartRefCode: cart, refCodePid: `${reference}-${index}`, cantProducts: line.quantity, comments: line.comments ?? '', dataOptional: line.optionals, ...(line.free ? { free: true } : {}),
        dataExtra: line.extras.map(extra => ({ pId: line.productId, exPid: extra.extraId, exState: 1, extraName: extra.name, extraPrice: extra.unitPrice, quantity: extra.quantity }))
      })),
      paymentInput: {
        methodId: method.payId, amountApplied: formatMinor(version.netMinor), idempotencyKey: version.idempotencyKey, confirmed: true, authorizationReference: version.externalReference,
        ...(cash ? { cashTendered: formatMinor(version.settledMinor), expectedChange: '0.00', ...(version.rounding ? { cashRounding: version.rounding } : {}) } : {})
      }
    } as unknown as RegisterSaleCommand
    const left = new Map([...version.returned].map(([unit, cost]) => [unit, { ...cost }]))
    const sale = RegisterSaleFactory({
      idStore: this.store, financialEnabled: true, cashActor: () => version.actor, command, publish: async () => undefined,
      within: {
        transaction: this.transaction, soldLine: index => lines[index]?.terms ?? null,
        frozenCost: (unit, quantity) => {
          const pool = left.get(`${unit.unitType}:${unit.unitId}`)

          if (!pool || pool.qty <= 0) return undefined
          const qty = Math.min(quantity, pool.qty)
          const costMinor = qty === pool.qty ? pool.costMinor : divHalfUp(pool.costMinor * BigInt(qty), BigInt(pool.qty))

          pool.qty -= qty
          pool.costMinor -= costMinor

          return { qty, costMinor, keptByOriginal: pool.keptByOriginal }
        }
      }
    })
    const result = await sale.execute(command, { userId: version.actor.id, canApproveDiscount: true })
    const saleId = (result.data as { stPId?: string } | null)?.stPId

    if (!result.success || !saleId) throw new CorrectionError('CORRECTION_NOT_REGISTERED', String(result.message ?? 'No se pudo registrar la versión nueva').replace(/^La venta no se registró: /, ''))

    await this.inheritContext(version, saleId)
    this.registered = true

    return { saleId }
  }

  /** Mesa, canal y vendedor son de la venta, no de quien la corrige. La cuenta de la mesa ya se cerró y no se toca. */
  private async inheritContext ({ originalSaleId, reference, lines: kept }: NewVersion, saleId: string): Promise<void> {
    const reader = new SaleHistoryReader(this.store)
    const [from, to] = [await reader.locate(this.sql, { saleId: originalSaleId }), await reader.locate(this.sql, { saleId })]

    ensure(from && to, 'CORRECTION_SALE_NOT_FOUND', 'No encontramos esa venta')
    const source = String(await partitionRouter.forKey(this.sql, 'sale', from.partitionKey))
    const target = String(await partitionRouter.forKey(this.sql, 'sale', to.partitionKey))
    const [context] = await this.sql.query<Row>(`SELECT "channel","pickUp","tableId","tableNameSnapshot","tableSectionSnapshot" FROM ${source} WHERE "saleNo"=:saleNo`, { saleNo: from.saleNo })

    await this.sql.exec(`UPDATE ${target} SET ${Object.keys(context).map(column => `"${column}"=:${column}`).join(',')} WHERE "saleNo"=:saleNo`, { ...context, saleNo: to.saleNo })
    await this.sql.exec(`UPDATE ${this.sql.table('sale_index')} SET "channel"=:channel,"tableId"=:tableId WHERE "saleId"=:saleId`, { channel: context.channel, tableId: context.tableId, saleId })
    const sellers = new Map((await this.sql.query<{ lineId: string, sellerId: string }>(`SELECT "lineId","sellerId" FROM ${String(await partitionRouter.forKey(this.sql, 'sale_line', from.partitionKey))} WHERE "saleNo"=:saleNo AND "sellerId" IS NOT NULL`, { saleNo: from.saleNo })).map(row => [row.lineId, row.sellerId]))

    if (!sellers.size) return
    const lines = String(await partitionRouter.forKey(this.sql, 'sale_line', to.partitionKey))

    for (const [index, line] of kept.entries()) {
      const sellerId = line.fromLineId === null ? undefined : sellers.get(line.fromLineId)

      if (sellerId) await this.sql.exec(`UPDATE ${lines} SET "sellerId"=:sellerId WHERE "saleNo"=:saleNo AND "refCodePid"=:refCodePid`, { sellerId, saleNo: to.saleNo, refCodePid: `${reference}-${index}` })
    }
  }
}

export class SequelizeCorrectionsRepository implements CorrectionsRepository {
  private readonly cash: SequelizeCashRepository

  constructor (readonly idStore: string) { this.cash = new SequelizeCashRepository(idStore, connect()) }

  async transaction<T> (work: (unit: CorrectionWork) => Promise<T>): Promise<T> {
    let stock = false
    let fiscal = false
    const value = await this.cash.transaction(async tx => {
      const unit = new SqlCorrectionWork(tx, this.idStore, this.cash)
      const result = await work(unit)

      stock = unit.refunds.stockChanged || unit.registered
      fiscal = unit.refunds.fiscalPending

      return result
    })

    if (stock) scheduleInventoryFlush(this.idStore)
    if (fiscal) scheduleFiscal(this.idStore)

    return value
  }

  async read<T> (work: (unit: CorrectionWork) => Promise<T>): Promise<T> { return await this.cash.read(async tx => await work(new SqlCorrectionWork(tx, this.idStore, this.cash))) }

  async rehearse<T> (work: (unit: CorrectionWork) => Promise<T>): Promise<T> {
    try {
      return await this.cash.transaction<T>(async tx => { throw new Rehearsed(await work(new SqlCorrectionWork(tx, this.idStore, this.cash))) })
    } catch (error) {
      if (error instanceof Rehearsed) return error.value as T
      throw error
    }
  }
}
