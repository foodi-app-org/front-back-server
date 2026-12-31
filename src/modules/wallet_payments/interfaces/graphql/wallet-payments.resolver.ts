import { GraphQLError } from 'graphql'
import type { CashPermission } from '@modules/cash_management/infrastructure/validators/cash-access'
import { authorizedCash, permission, sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { canApproveDiscount, visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import type { GraphQLContext } from '@shared/types/context'
import { LogDanger } from '@shared/utils/logger.utils'

import type {
 AccountInput, CheckoutView, ManualAccountInput
} from '../../application/wallet-checkout.service'
import { readQr } from '../../domain/emv-qr'
import {
 DEFAULT_SETTINGS, type WalletAttempt, type WalletOperator, type WalletSettings
} from '../../domain/ports'
import {
 fromProviderAmount, requireWallet, WalletError, type WalletMode
} from '../../domain/wallet-payment'
import { isInstalled } from '../../infrastructure/installed'
import { walletContext, walletEnvironment } from '../../main/wallet.factory'

const iso = (ms: number): string => new Date(ms).toISOString()
const requestedAmount = (amount?: string | null): bigint | null => {
  if (amount == null || amount === '') return null
  const minor = fromProviderAmount(amount)

  requireWallet(minor !== null, 'WALLET_AMOUNT_INVALID', 'El importe del cobro no es válido')

  return minor
}
const limitOf = (limit?: number | null): number => Math.min(100, Math.max(1, limit ?? 50))
const attemptView = (attempt: WalletAttempt) => ({
  id: attempt.id, amountMinor: attempt.amountMinor.toString(), status: attempt.status, reference: attempt.reference, transactionId: attempt.transactionId, lastCode: attempt.lastCode,
  // Solo se muestra el código que todavía se debe pagar: uno soltado o en duda no se vuelve a ofrecer.
  qrValue: attempt.status === 'PENDING' ? attempt.qrValue : null, unconfirmed: attempt.failures > 0, createdAt: iso(attempt.createdAtMs)
})
const checkoutView = ({ checkout, attempts, receipts, outstandingMinor }: CheckoutView) => {
  const views = attempts.map(attemptView)

  return {
    id: checkout.id, saleReference: checkout.saleReference, mode: checkout.mode, status: checkout.status, saleTotalMinor: checkout.saleTotalMinor.toString(), walletTotalMinor: checkout.walletTotalMinor.toString(),
    receivedMinor: (checkout.walletTotalMinor - outstandingMinor).toString(), outstandingMinor: outstandingMinor.toString(), saleId: checkout.saleId, problem: checkout.problem,
    environment: checkout.mode === 'MANUAL' ? null : attempts.at(-1)?.environment ?? null, createdAt: iso(checkout.createdAtMs), attempt: views.at(-1) ?? null, attempts: views,
    receipts: receipts.map(receipt => ({
      id: receipt.id, externalId: receipt.externalId.startsWith('SIN-REFERENCIA:') ? 'Sin referencia' : receipt.externalId, verification: receipt.confirmedBy === null ? 'PROVIDER' : 'MANUAL', confirmedBy: receipt.confirmedBy, sessionId: receipt.sessionId, amountMinor: receipt.amountMinor.toString(), status: receipt.status, confirmedAt: iso(receipt.confirmedAtMs)
    }))
  }
}
const run = async <T>(operation: string, work: () => Promise<T>): Promise<T> => {
  try { return await work() } catch (error) {
    if (error instanceof GraphQLError) throw error
    const code = (error as { code?: unknown } | null)?.code

    if (error instanceof WalletError || (error instanceof Error && error.name === 'CashError' && typeof code === 'string')) throw new GraphQLError((error as Error).message, { extensions: { code: String(code) } })
    // Solo el nombre: el mensaje de un driver puede traer la consulta con datos.
    LogDanger(`[wallet-payments] ${operation}: ${error instanceof Error ? error.name : 'unknown'}`)
    throw new GraphQLError('No fue posible completar la operación. El estado del cobro no cambió por esta respuesta: vuelve a consultarlo.', { extensions: { code: 'WALLET_OPERATION_FAILED' } })
  }
}
const open = async (context: GraphQLContext, grant: CashPermission) => {
  const actor = authorizedCash(context, grant)

  requireWallet(await isInstalled(actor.storeId), 'WALLET_DISABLED', 'El cobro con QR verificado no está instalado en este comercio')

  return { actor, ...walletContext(actor.storeId) }
}
const operatorOf = (context: GraphQLContext): WalletOperator => {
  const actor = authorizedCash(context, 'collect')

  return { ...actor, canApproveDiscount: canApproveDiscount(context.access, actor.storeId), tables: visibilityScope(context.access, actor.storeId, 'tables'), orders: visibilityScope(context.access, actor.storeId, 'orders') }
}
/** Un cajero ve y opera los cobros que inició o que él registra; quien administra finanzas, todos. */
const visible = async (context: GraphQLContext, id: string) => {
  const opened = await open(context, 'collect')
  const view = await opened.service.view(String(id))

  requireWallet(view && ([view.checkout.openedBy, view.checkout.operatorId].includes(opened.actor.id) || permission(opened.actor, 'audit')), 'WALLET_CHECKOUT_NOT_FOUND', 'El cobro no existe')

  return { ...opened, view }
}
const setup = async (context: GraphQLContext) => {
  const { storeId } = sessionActor(context)
  const environment = walletEnvironment()

  if (!await isInstalled(storeId)) return { enabled: false, environment, vaultAvailable: false, manual: null, settings: DEFAULT_SETTINGS, canConfirm: false }
  const { repository, vaultAvailable } = walletContext(storeId)
  const [account, manual, settings] = await Promise.all([repository.activeAccount(), repository.manualAccount(), repository.settings()])

  return {
    enabled: Boolean(account && environment && account.environment === environment), environment, vaultAvailable, payId: account?.payId ?? null, merchantCode: account?.merchantCode ?? null,
    clientHint: account?.clientHint ?? null, verifiedAt: account?.verifiedAtMs ? iso(account.verifiedAtMs) : null, version: account?.version ?? null, settings, canConfirm: settings.confirmBy === 'COLLECT' || permission(sessionActor(context), 'approve'),
    manual: manual && { ...manual, active: manual.status === 'ACTIVE', verifiedAt: manual.verifiedAtMs ? iso(manual.verifiedAtMs) : null }
  }
}

export const walletPaymentsResolvers = {
  Query: {
    walletPaymentSetup: async (_: unknown, _args: unknown, context: GraphQLContext) => await run('walletPaymentSetup', async () => await setup(context)),
    walletCheckout: async (_: unknown, { id, saleReference }: { id?: string | null, saleReference?: string | null }, context: GraphQLContext) => await run('walletCheckout', async () => {
      if (id) return checkoutView((await visible(context, id)).view)
      const found = saleReference ? await (await open(context, 'collect')).repository.latestCheckout(String(saleReference)) : null

      return found ? checkoutView((await visible(context, found.id)).view) : null
    }),
    walletPendingCheckouts: async (_: unknown, { limit }: { limit?: number | null }, context: GraphQLContext) => await run('walletPendingCheckouts', async () => {
      const { actor, service } = await open(context, 'collect')

      return (await service.pending(limitOf(limit), permission(actor, 'audit') ? null : actor.id)).map(checkoutView)
    }),
    walletIncidents: async (_: unknown, { limit }: { limit?: number | null }, context: GraphQLContext) => await run('walletIncidents', async () =>
      (await (await open(context, 'audit')).repository.incidents(limitOf(limit))).map(event => ({ id: event.id, checkoutId: event.checkoutId, attemptId: event.attemptId, kind: event.kind, detail: event.detail, at: iso(event.atMs) }))),
    inspectWalletQr: async (_: unknown, { value }: { value: string }, context: GraphQLContext) => await run('inspectWalletQr', async () => {
      await open(context, 'manage')
      const { problem, standard, merchantName, city } = readQr(value.trim())

      return { valid: problem === null, standard, merchantName, city, problem }
    })
  },
  Mutation: {
    saveWalletAccount: async (_: unknown, { input }: { input: AccountInput }, context: GraphQLContext) => await run('saveWalletAccount', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.saveAccount(actor.id, input)

      return await setup(context)
    }),
    retireWalletAccount: async (_: unknown, _args: unknown, context: GraphQLContext) => await run('retireWalletAccount', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.retireAccount(actor.id)

      return await setup(context)
    }),
    testWalletAccount: async (_: unknown, _args: unknown, context: GraphQLContext) => await run('testWalletAccount', async () => await (await open(context, 'manage')).service.testAccount()),
    saveWalletManualAccount: async (_: unknown, { input }: { input: ManualAccountInput }, context: GraphQLContext) => await run('saveWalletManualAccount', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.saveManualAccount(actor.id, input)

      return await setup(context)
    }),
    setWalletManualActive: async (_: unknown, { active }: { active: boolean }, context: GraphQLContext) => await run('setWalletManualActive', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.setManualActive(actor.id, active)

      return await setup(context)
    }),
    retireWalletManualAccount: async (_: unknown, _args: unknown, context: GraphQLContext) => await run('retireWalletManualAccount', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.retireManualAccount(actor.id)

      return await setup(context)
    }),
    saveWalletSettings: async (_: unknown, { input }: { input: Partial<WalletSettings> }, context: GraphQLContext) => await run('saveWalletSettings', async () => {
      const { actor, service } = await open(context, 'manage')

      await service.saveSettings(actor.id, input)

      return await setup(context)
    }),
    confirmWalletManualPayment: async (_: unknown, { id, input }: { id: string, input: { confirmationId: string, received: string, reference?: string | null, cashSessionId: string } }, context: GraphQLContext) => await run('confirmWalletManualPayment', async () => {
      const { actor, service, view } = await visible(context, id)
      const receivedMinor = requestedAmount(input.received)

      requireWallet(receivedMinor !== null, 'WALLET_AMOUNT_INVALID', 'Escribe el valor que llegó a Nequi')

      return checkoutView(await service.confirmManual(view.checkout.id, { id: actor.id, canApprove: permission(actor, 'approve') }, { confirmationId: String(input.confirmationId).toLowerCase(), receivedMinor, reference: input.reference, sessionId: String(input.cashSessionId) }))
    }),
    startWalletCheckout: async (_: unknown, { sale, amount, mode }: { sale: unknown, amount?: string | null, mode?: WalletMode | null }, context: GraphQLContext) => await run('startWalletCheckout', async () => {
      const { service } = await open(context, 'collect')

      // La licencia se decide en el ensayo, con la misma compuerta que la caja.
      return checkoutView(await service.start(sale, operatorOf(context), requestedAmount(amount), mode ?? 'VERIFIED'))
    }),
    nextWalletQr: async (_: unknown, { id, amount }: { id: string, amount?: string | null }, context: GraphQLContext) => await run('nextWalletQr', async () => {
      const { service, view } = await visible(context, id)

      return checkoutView(await service.requestNext(view.checkout.id, requestedAmount(amount)))
    }),
    refreshWalletCheckout: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => await run('refreshWalletCheckout', async () => {
      const { service, view } = await visible(context, id)

      for (const attempt of view.attempts) await service.check(attempt.id, 'PERSON')

      return checkoutView((await service.view(view.checkout.id))!)
    }),
    releaseWalletCheckout: async (_: unknown, { id, reason }: { id: string, reason?: string | null }, context: GraphQLContext) => await run('releaseWalletCheckout', async () => {
      const { actor, service, view } = await visible(context, id)
      const text = reason?.trim() ?? ''

      return checkoutView(await service.release(view.checkout.id, actor.id, text.length >= 5 && permission(actor, 'approve') ? { reason: text } : null))
    }),
    retryWalletSettlement: async (_: unknown, { id, cashSessionId }: { id: string, cashSessionId: string }, context: GraphQLContext) => await run('retryWalletSettlement', async () => {
      const { service, view } = await visible(context, id)

      return checkoutView(await service.retrySettlement(view.checkout.id, operatorOf(context), String(cashSessionId)))
    }),
    requestWalletReversal: async (_: unknown, { attemptId, phone }: { attemptId: string, phone: string }, context: GraphQLContext) => await run('requestWalletReversal', async () => {
      const { actor, service } = await open(context, 'approve')

      return checkoutView(await service.requestReversal(String(attemptId), actor.id, phone.replace(/\s/g, '')))
    }),
    resolveWalletIncident: async (_: unknown, { id, resolution }: { id: string, resolution: string }, context: GraphQLContext) => await run('resolveWalletIncident', async () => {
      const { actor, service } = await open(context, 'approve')

      await service.resolveIncident(String(id), actor.id, resolution)

      return true
    })
  }
}
