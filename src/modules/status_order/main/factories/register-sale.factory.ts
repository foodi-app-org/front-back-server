import type { PubSub } from 'graphql-subscriptions'
import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import { AuthorizeSalePaymentUseCase } from '@modules/cash_management/application/use-cases/session-payment-policy.use-cases'
import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { SequelizeFinancialMethodReader } from '@modules/cash_management/infrastructure/repositories/sequelize-financial-method.reader'
import { SequelizeSessionPaymentPolicyRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-session-payment-policy.repository'
import { ClientServicesTenantFactory } from '@modules/clients/main/factories/roles-services.factory'
import { validateQuote } from '@modules/delivery/infrastructure/validators/delivery.validator'
import { DeliveryServicesTenantFactory } from '@modules/delivery/main/factories/delivery-services.factory'
import { scheduleFiscal } from '@modules/electronic_invoicing/infrastructure/fiscal-schedule'
import { recordFiscalIntent } from '@modules/electronic_invoicing/infrastructure/repositories/record-intent'
import { SaleCosting } from '@modules/inventory_valuation/application/sale-costing'
import { ExtraStockServicesTenantFactory } from '@modules/product_extra/infrastructure/inventory/extra-stock.factory'
import { SequelizeRecipeRepository } from '@modules/recipes/infrastructure/recipe.repository'
import { StatusOrderTypesServicesTenantFactory } from '@modules/status_order_types/main/factories/status_order_types.factory'
import { recordSaleDemand } from '@modules/stock/infrastructure/reservations/reservation-sql'
import { StockServicesTenantFactory } from '@modules/stock/main/factories/stock.factory'
import { StoreServicesPublic } from '@modules/store/infrastructure/services'
import { resolveLineTax } from '@modules/taxes/domain/resolve-line-tax'
import { loadTaxProfile } from '@modules/taxes/infrastructure/load-tax-profile'
import { withSalesHistory } from '@modules/taxes/infrastructure/sales-history'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import { WalletError } from '@modules/wallet_payments/domain/wallet-payment'
import { assertNotWalletSale } from '@modules/wallet_payments/infrastructure/sale-gate'
import { StatusTypeOrder } from '@shared/constants/statusTypeOrder'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import type { Transaction } from 'sequelize'

import { isTenantSchemaOutdated, TENANT_SCHEMA_OUTDATED } from '../../../../shared/infrastructure/db/sequelize/migrations/tenant-runner'
import type {
 RegisterSaleCommand, RegisterSaleDeps, SalePaymentPort, TableSaleEvent, TableSessionSettlement
} from '../../application/register-sale/register-sale.ports'
import {
 RegisterSaleUseCase, SaleAbort, saleFailure
} from '../../application/register-sale/register-sale.usecase'
import { SalePaymentRegistration } from '../../application/sale-payment-registration'
import { SALE_DISCOUNT_FORBIDDEN, SaleValidationError } from '../../application/sale-pricing-policy'
import { loadMaxDiscountPercent } from '../../infrastructure/max-discount-percent.reader'
import { SaleHistoryWriter } from '../../infrastructure/persistence/sale-history.writer'
import { SequelizeSalePricingRepository } from '../../infrastructure/repositories/sequelize-sale-pricing.repository'
import { StatusOrderServicesTenantFactory } from '../../infrastructure/services'
import { shoppingCartItemSchema, statusOrderSchema } from '../../infrastructure/validators'

type Details = Array<{ message: string; path: Array<string | number>; type: string; context?: unknown }>
const toDetails = (details: Details) => details.map(({ message, path, type, context }) => ({ message, path, type, context }))
const asTx = (tx: unknown) => tx as Transaction
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Composition root for a POS sale: wires the existing Sequelize services into the
 * RegisterSaleUseCase ports. One connection, one managed transaction per sale.
 */
export function RegisterSaleFactory (options: {
  idStore: string
  financialEnabled: boolean
  /** Subscription verdicts of this request (new sale / open order). */
  license?: RegisterSaleDeps['license']
  /** Resolves the authorized cashier; only called for cash-managed stores. */
  cashActor: () => Actor
  command: RegisterSaleCommand
  publish: (order: { id: string; idStore: string; pCodeRef: string }) => Promise<void>
  /** Post-commit table activity (never throws). */
  publishTableSale?: (event: TableSaleEvent) => Promise<void>
  /** Post-commit sale notice (never throws). */
  notifySale?: RegisterSaleDeps['notifySale']
  /** Closes table sessions inside the sale transaction (phase 2). */
  tableSessions?: (db: ReturnType<typeof connect>) => TableSessionSettlement
  /** Completes the charged POS waitlist order inside the sale transaction. */
  pendingSales?: () => NonNullable<RegisterSaleDeps['pendingSales']>
  pubsub?: PubSub
  /** Pago ya verificado por el proveedor: se aplica en la transacción de la venta. Sin esto, un medio verificado se rechaza. */
  verifiedPayment?: { /** Medio con evidencia; los demás de la venta pasan la misma compuerta que en caja. */ payId: string, /** Antes de descontar inventario: la reserva del cobro no compite con su propia venta. */ consume?: (transaction: Transaction) => Promise<void>, applied: (sale: { saleId: string }, transaction: Transaction) => Promise<void> }
  /** Ensayo: ejecuta el registro completo y lo revierte. Avisa si llegó al final sin rechazos. */
  rehearsal?: { passed: () => void }
  /**
   * Corrección de una venta: la versión nueva se registra dentro de la transacción de quien llama. Los avisos salen
   * cuando ESA transacción se confirma; si se revierte, no queda nada.
   */
  within?: { transaction: Transaction; soldLine: NonNullable<RegisterSaleDeps['soldLine']>
    /** Costo con el que acaban de volver `quantity` unidades (o menos) de esta venta. */
    frozenCost: (unit: { unitType: 'PRODUCT' | 'EXTRA'; unitId: string }, quantity: number) => { qty: number; costMinor: bigint; keptByOriginal?: boolean } | undefined }
}): RegisterSaleUseCase {
  const { idStore } = options
  let fiscalPending = false
  const db = connect()
  const orders = StatusOrderServicesTenantFactory(idStore)
  const pricing = new SequelizeSalePricingRepository(idStore)
  const history = new SaleHistoryWriter(idStore, async (pId, transaction) => {
    const product = await models.Product.schema(getTenantName(idStore)).findOne({
      where: { pId }, transaction, raw: true,
      attributes: ['pName', 'pCode', 'ProPrice', 'carProId', 'ProBarCode', 'itemType', 'vat', 'taxCode', 'priceIncludesTax']
    })

    return product as never
  })
  const extraStock = ExtraStockServicesTenantFactory(idStore, options.pubsub as never)
  const parentStock = StockServicesTenantFactory(idStore, options.pubsub as never)
  const delivery = DeliveryServicesTenantFactory(idStore)
  const deps: RegisterSaleDeps = {
    storeId: idStore,
    financialEnabled: options.financialEnabled,
    createPayment: () => {
      const actor = options.cashActor()
      const cashRepository = new SequelizeCashRepository(idStore, db)
      const authorizer = new AuthorizeSalePaymentUseCase(
        new SequelizeSessionPaymentPolicyRepository(idStore, cashRepository),
        new SequelizeFinancialMethodReader(idStore, cashRepository)
      )
      const registration = new SalePaymentRegistration(cashRepository, actor, options.command, authorizer) as unknown as SalePaymentPort

      // Dentro de otra transacción no hay reintento que buscar: la corrección ya es idempotente por su propio registro.
      // El medio con QR verificado lo rechaza la corrección misma (`planContent`): solo ella sabe si hay una diferencia por cobrar.
      return options.within
        ? { findVerifiedReplay: async () => null, prepare: tx => registration.prepare(tx), record: (...args) => registration.record(...args) }
        : {
            findVerifiedReplay: () => registration.findVerifiedReplay(),
            prepare: async tx => {
              await assertNotWalletSale(idStore, options.command, asTx(tx), options.verifiedPayment?.payId ?? null).catch(error => { throw error instanceof WalletError ? new CashError(error.code, error.message) : error })

              const prepared = await registration.prepare(tx)

              await options.verifiedPayment?.consume?.(asTx(tx))

              return prepared
            },
            record: async (prepared, saleId, ...rest) => {
              await registration.record(prepared, saleId, ...rest)
              await options.verifiedPayment?.applied({ saleId }, asTx((prepared as unknown as { tx: { transaction: unknown } }).tx.transaction))
            }
          }
    },
    runInTransaction: async work => options.within
      ? await work(options.within.transaction)
      : await db.transaction(async tx => {
        const result = await work(tx)

        if (options.rehearsal) { options.rehearsal.passed(); throw new SaleAbort(saleFailure('SALE_REHEARSAL')) }

        return result
      }),
    ...(options.within ? { soldLine: options.within.soldLine } : {}),
    storeExists: async () => Boolean(await StoreServicesPublic.findById.execute(idStore)),
    // D-12: sin leer el tope no se aplica un descuento sin permiso (rechazo definitivo, nada escrito).
    maxDiscountPercent: async () => await loadMaxDiscountPercent(idStore).catch(() => {
      throw new SaleValidationError('No fue posible leer el descuento máximo de la tienda', SALE_DISCOUNT_FORBIDDEN)
    }),
    orders: {
      findByReference: ref => orders.getOneByCodeRef.execute(ref) as never,
      // ADR-P10: header + sale_index in the light history, same transaction as the lines.
      create: (sale, tx) => history.createHeader(sale as never, asTx(tx)) as never
    },
    lookups: {
      concludedStatusId: async () => (await StatusOrderTypesServicesTenantFactory(idStore).findByName.execute(StatusTypeOrder.CONCLUDES))?.idStatus,
      defaultClientId: async () => (await ClientServicesTenantFactory(idStore).findById.execute(idStore))?.data?.cliId,
      clientDeleted: async (cliId, tx) => {
        const transaction = asTx(tx)
        const row = await models.Client.schema(getTenantName(idStore)).findOne({ where: { cliId, idStore }, attributes: ['clState'], transaction, lock: transaction.LOCK.UPDATE })

        return Number(row?.clState ?? 1) === -1
      }
    },
    catalog: {
      lockProducts: (pIds, tx) => pricing.lockProducts(pIds, asTx(tx)),
      lockExtras: (exPids, tx) => pricing.lockExtras(exPids, asTx(tx)),
      getProduct: (pId, tx) => pricing.getProduct(pId, asTx(tx)),
      getExtras: (pId, selections, tx) => pricing.getExtras(pId, selections, asTx(tx)),
      readSoldRows: (cartRef, pCodeRef, tx) => history.readSoldRows(cartRef, pCodeRef, asTx(tx)),
      getOptionalRules: async (pId, tx) => {
        const tenant = getTenantName(idStore)
        const groups = await models.ProductOptionalExtra.schema(tenant).findAll({
          where: { pId, state: 1 },
          attributes: ['opExPid', 'code', 'OptionalProName', 'numbersOptionalOnly', 'numbersOptionalMin', 'required'],
          transaction: asTx(tx)
        })

        if (groups.length === 0) return []
        // Una lista sin opciones activas no puede exigir selección.
        const withOptions = new Set((await models.ProductSubOptionalExtra.schema(tenant).findAll({
          where: { exCodeOptionExtra: groups.map(group => group.code), state: 1 },
          attributes: ['exCodeOptionExtra'],
          transaction: asTx(tx)
        })).map(sub => sub.exCodeOptionExtra))

        return groups
          .filter(group => withOptions.has(group.code))
          .map(group => {
            const max = Math.max(1, Number(group.numbersOptionalOnly) || 1)
            // required=1 con mínimo 0 es un dato antiguo: equivale a mínimo 1.
            const legacyMin = Number(group.required) === 1 ? 1 : 0
            const min = Math.min(max, Math.max(legacyMin, Number(group.numbersOptionalMin ?? legacyMin)))

            return { opExPid: String(group.opExPid), code: String(group.code), name: group.OptionalProName, min, max }
          })
      }
    },
    taxes: {
      loadProfile: async (at) => await withSalesHistory(idStore, await loadTaxProfile(idStore, undefined, at)),
      resolveLineTax,
      recordLineTaxes: (lines, tx) => history.recordLineTaxes(lines, asTx(tx)),
      recordSaleTaxLines: (input, tx) => history.recordSaleTaxLines(input, asTx(tx))
    },
    recipes: {
      ingredientsOf: async (productIds, tx) => await new SequelizeRecipeRepository(idStore).ingredientsOf(productIds, asTx(tx)),
      explode: async (productId, quantity, tx) => await new SequelizeRecipeRepository(idStore).explode(productId, quantity, asTx(tx))
    },
    costing: {
      issue: async (unit, quantity, saleRef, tx, recipe) => { await new SaleCosting(idStore, asTx(tx)).issue(unit, quantity, saleRef, recipe, options.within?.frozenCost(unit, quantity)) },
      post: async (input, tx) => {
        await new SaleCosting(idStore, asTx(tx)).post(new SequelizeCashRepository(idStore).bind(asTx(tx)), { ...input, accountingDate: bogotaDate() })
      }
    },
    stock: {
      decrementProduct: async (pId, quantity, tx, source) => { await parentStock.decrement(pId, quantity, idStore, asTx(tx), { source }) },
      decrementExtra: async (exPid, quantity, tx, source) => { await extraStock.decrement(exPid, quantity, idStore, asTx(tx), { source }) },
      announceDemands: (demands, tx) => { for (const { pId, ...demand } of demands) recordSaleDemand(asTx(tx), 'PRODUCT', pId, demand) }
    },
    cart: {
      createLine: (line, tx) => history.createLine(line as never, asTx(tx)) as never,
      createSoldExtras: (rows, tx) => history.createSoldExtras(rows as never, asTx(tx)) as never,
      createSoldOptionals: (rows, tx) => history.createSoldOptionals(rows as never, asTx(tx)) as never
    },
    tables: {
      findActive: async (tableId, tx) => {
        // store_tables.tableId is a UUID: on Postgres a malformed id would abort the transaction.
        if (!UUID.test(tableId)) return null
        const row = await models.Table.schema(getTenantName(idStore)).findOne({
          where: { tableId }, attributes: ['tableId', 'tableName', 'section', 'tableState'], transaction: asTx(tx), raw: true
        }) as { tableId: string; tableName: string; section: string | null; tableState: number } | null

        // tableState only activates/deactivates a table (0 = deactivated); occupancy comes from sessions.
        if (!row || Number(row.tableState) === 0) return null

        return { tableId: String(row.tableId), tableName: String(row.tableName), section: row.section ?? null }
      }
    },
    ...(options.tableSessions ? { tableSessions: options.tableSessions(db) } : {}),
    ...(options.pendingSales ? { pendingSales: options.pendingSales() } : {}),
    ...(options.license ? { license: options.license } : {}),
    delivery: {
      validateQuote: raw => validateQuote(raw as never) as never,
      quote: (input, tx) => delivery.quote.execute(input as never, asTx(tx)) as never,
      record: async (input, tx) => { await delivery.record.execute(input as never, asTx(tx)) },
      getSaleDelivery: (ref, tx) => delivery.getSaleDelivery.execute(ref, asTx(tx)) as never
    },
    validation: {
      line: (item, userId) => {
        const { error } = shoppingCartItemSchema.validate({ ProPrice: 0, id: userId, ...item }, { abortEarly: false })

        return error ? toDetails(error.details as Details) : null
      },
      header: sale => {
        const { error, value } = statusOrderSchema.validate(sale, { abortEarly: false })

        return { errors: error ? toDetails(error.details as Details) : null, value }
      }
    },
    recordFiscalIntent: async (sale, tx) => { fiscalPending = await recordFiscalIntent(idStore, asTx(tx), { kind: 'SALE', id: sale.saleId, reference: sale.reference }) },
    publishSale: async order => {
      const announce = async (): Promise<void> => {
        if (fiscalPending) scheduleFiscal(idStore)
        await options.publish(order)
      }

      if (options.within) options.within.transaction.afterCommit(() => { void announce().catch(() => undefined) })
      else await announce()
    },
    ...(options.publishTableSale ? { publishTableSale: options.publishTableSale } : {}),
    ...(options.notifySale ? { notifySale: options.notifySale } : {})
  }
  const useCase = new RegisterSaleUseCase(deps)
  // N30 (lote 5): tenant con migraciones fallidas → rechazo claro, no "column does not exist" a mitad de la venta.
  const execute = useCase.execute.bind(useCase)

  useCase.execute = async (command, actor) => isTenantSchemaOutdated(idStore) ? saleFailure(TENANT_SCHEMA_OUTDATED) : await execute(command, actor)

  return useCase
}
