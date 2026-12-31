import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import { publishPendingSalesActivity } from '@modules/pending_sales/infrastructure/realtime/pending-sales-activity'
import { pendingSaleSettlement } from '@modules/pending_sales/main/factories/pending-sales.factory'
import type { RegisterSaleCommand } from '@modules/status_order/application/register-sale/register-sale.ports'
import { salesOf } from '@modules/status_order/domain/ports/sale-records.port'
import { RegisterSaleFactory } from '@modules/status_order/main/factories/register-sale.factory'
import { scheduleInventoryFlush } from '@modules/stock/infrastructure/outbox/inventory-outbox.relay'
import { publishTableSaleActivity, tableSessionSettlement } from '@modules/tables/main/factories/table-sessions.factory'
import { notifyStoreOfSale } from '@modules/whatsapp_sessions/infrastructure/sale-notice'
import { SocketEvents } from '@shared/constants/socket-events'
import { LogDanger, LogWarning } from '@shared/utils/logger.utils'
import type { PubSub } from 'graphql-subscriptions'
import type { Transaction } from 'sequelize'

import type {
 AdvanceBook, SaleSettler, StockHold, WalletCheckout, WalletOperator
} from '../domain/ports'
import { walletPortion } from '../domain/sale-command'
import {
 outstanding, requireWallet, type WalletEnvironment
} from '../domain/wallet-payment'
import type { WalletRepository } from '../infrastructure/wallet.repository'

/** Registra la venta con el mismo caso de uso que la caja; aquí solo se decide quién la firma y qué recibos la pagan. */
export function saleSettler ({ storeId, repository, environment, stock, advances, pubsub }: {
  storeId: string, repository: WalletRepository, environment: () => WalletEnvironment | null, pubsub?: PubSub
  stock: StockHold<Transaction> & { consume: (checkout: WalletCheckout, transaction: Transaction) => Promise<void> }, advances: AdvanceBook<Transaction>
}): SaleSettler {
  const build = (command: RegisterSaleCommand, operator: WalletOperator, extra: Partial<Parameters<typeof RegisterSaleFactory>[0]>) => RegisterSaleFactory({
    idStore: storeId, financialEnabled: true, command, pubsub,
    cashActor: () => ({ id: operator.id, storeId, ...(operator.rbac ? { rbac: operator.rbac } : {}) }),
    tableSessions: () => tableSessionSettlement(storeId, { id: operator.id, scope: operator.tables }),
    pendingSales: () => pendingSaleSettlement(storeId, operator.orders),
    publish: async order => {
      scheduleInventoryFlush(storeId)
      await pubsub?.publish(SocketEvents.NEW_STORE_ORDER, { newStoreOrder: order }).catch(() => { LogWarning('[wallet-payments] venta registrada sin aviso en vivo') })
    },
    publishTableSale: async event => { try { publishTableSaleActivity(event) } catch { LogDanger('[wallet-payments] table activity not published') } },
    notifySale: notifyStoreOfSale,
    ...extra
  })
  const buyer = (operator: WalletOperator) => ({ userId: operator.id, canApproveDiscount: operator.canApproveDiscount })
  /** Misma transacción que la venta: o quedan los dos, o ninguno. */
  const apply = async (checkout: WalletCheckout, saleId: string, transaction: Transaction): Promise<void> => {
    await repository.lockCheckout(checkout.id, transaction)
    const [receipts, attempts] = [await repository.receipts([checkout.id], transaction), await repository.attempts([checkout.id], transaction)]
    const now = Date.now()

    requireWallet(outstanding(checkout.walletTotalMinor, receipts) === BigInt(0), 'WALLET_NOT_READY', 'El cobro electrónico no cubre la venta')
    // Un cobro automático exige el ambiente de este equipo; uno manual no trae evidencia de ningún ambiente del proveedor.
    requireWallet(attempts.filter(attempt => attempt.status === 'APPROVED').every(attempt => attempt.environment === (checkout.mode === 'MANUAL' ? 'MANUAL' : environment())), 'WALLET_ENVIRONMENT_MISMATCH', 'Un pago de pruebas no puede cerrar una venta real')
    const cash = new SequelizeCashRepository(storeId).bind(transaction)
    const [payment] = await cash.query<{ id: string, amountAppliedMinor: unknown }>(
      `SELECT "id", "amountAppliedMinor" FROM ${cash.table('sale_payments')} WHERE "saleId" = :saleId AND "payId" = :payId AND "direction" = 'COLLECTION' AND "status" = 'CONFIRMED'`,
      { saleId, payId: checkout.payId })

    requireWallet(payment && BigInt(payment.amountAppliedMinor as string) === checkout.walletTotalMinor, 'WALLET_NOT_READY', 'El pago registrado no coincide con lo que confirmó el proveedor')
    // El comprobante de la venta muestra la referencia del movimiento, no una escrita aparte.
    await cash.exec(`UPDATE ${cash.table('sale_payments')} SET "externalReference" = :reference WHERE "id" = :id`, { id: payment.id, reference: receipts.filter(receipt => receipt.status === 'HELD' && !receipt.externalId.startsWith('SIN-REFERENCIA:')).map(receipt => receipt.externalId).join(', ').slice(0, 100) || null })
    await advances.close(await repository.receiptIds({ checkoutId: checkout.id }, 'HELD', transaction), checkout.operatorId, now, transaction)
    const applied = await repository.moveReceipts({ checkoutId: checkout.id }, 'HELD', { status: 'APPLIED', saleId, salePaymentId: payment.id }, now, transaction)

    requireWallet(applied > 0 && await repository.moveCheckout(checkout.id, 'OPEN', { status: 'COMPLETED', saleId, problem: null, nextSettleAtMs: null, updatedAtMs: now }, transaction), 'WALLET_CHANGED', 'El cobro cambió mientras se registraba la venta')
    await repository.resolveEvents({ checkoutId: checkout.id, kind: ['SETTLE_FAILED'] }, 'system', 'La venta quedó registrada', now, transaction)
    await repository.log({ kind: 'SALE_REGISTERED', checkoutId: checkout.id, actorId: 'system', atMs: now }, transaction)
  }

  return {
    async rehearse (raw, operator, payId, replaced) {
      let passed = false
      const command = JSON.parse(raw) as RegisterSaleCommand
      // La misma compuerta de licencia que la caja: vende con plan y cobra una cuenta abierta solo dentro de la gracia.
      const result = await build(command, operator, { license: await LicensingServices.license.gate(storeId), rehearsal: { passed: () => { passed = true } }, verifiedPayment: { payId, consume: async transaction => { for (const id of replaced) await stock.release(id, transaction) }, applied: async () => undefined } }).execute(command, buyer(operator))

      if (passed) return { ok: true, message: '' }

      const blocked = (result.errors as Array<{ type?: string }> | undefined)?.some(item => item?.type === 'LICENSE_REQUIRED')

      return { ok: false, ...(blocked ? { code: 'LICENSE_REQUIRED' } : {}), message: result.success ? 'Esta venta ya está registrada: no se generó otro cobro' : result.message ?? 'La venta no se puede registrar' }
    },

    async settle (checkout, operator) {
      const command = JSON.parse(checkout.command) as RegisterSaleCommand

      walletPortion(command, checkout.payId)
      // Sin compuerta de licencia: la venta nació con el plan vigente y el cliente ya pagó.
      const result = await build(command, operator, { verifiedPayment: { payId: checkout.payId, consume: async transaction => { await stock.consume(checkout, transaction) }, applied: async ({ saleId }, transaction) => { await apply(checkout, saleId, transaction) } } }).execute(command, buyer(operator))
      const current = await repository.checkout(checkout.id)

      if (current?.status === 'COMPLETED') {
        if (result.success && command.pendingSaleId && pubsub) await publishPendingSalesActivity(pubsub, { eventType: 'COMPLETED', storeId, pendingSaleId: command.pendingSaleId, ticket: null, actorId: operator.id })

        return { ok: true, saleId: current.saleId ?? '' }
      }
      const existing = await new SequelizeCashRepository(storeId).read(async tx => await salesOf(tx).saleIdByReference(tx, storeId, checkout.saleReference))

      return { ok: false, covered: Boolean(existing), message: existing ? 'La venta ya quedó pagada por otra vía. El dinero del cobro electrónico está pendiente de revisión.' : result.message ?? 'La venta no se pudo registrar' }
    }
  }
}

/** Medio activo clasificado como billetera digital. SQL: `payment_methods.financialKind` lo administra caja fuera del modelo. */
export async function methodIsWallet (storeId: string, payId: string): Promise<boolean> {
  return await new SequelizeCashRepository(storeId).read(async tx => {
    const rows = await tx.query(`SELECT 1 AS "found" FROM ${tx.table('payment_methods')} WHERE "payId" = :payId AND "state" = 'active' AND "financialKind" = 'DIGITAL_WALLET'`, { payId })

    return rows.length === 1
  })
}

/** La caja que queda como evidencia de una confirmación: abierta y de quien confirma. SQL: caja no expone modelo Sequelize. */
export async function ownsOpenSession (storeId: string, sessionId: string, actorId: string, transaction: Transaction): Promise<boolean> {
  const cash = new SequelizeCashRepository(storeId).bind(transaction)
  const rows = await cash.query(`SELECT 1 AS "found" FROM ${cash.table('cash_sessions')} WHERE "id" = :sessionId AND "idStore" = :storeId AND "status" = 'OPEN' AND "openedBy" = :actorId`, { sessionId, storeId, actorId })

  return rows.length === 1
}
