import { GraphQLError } from 'graphql'
import { loadStoreTimezone } from '@modules/app_configurations/infrastructure/store-timezone.reader'
import { authorizedCash } from '@modules/cash_management/infrastructure/validators/cash-access'
import { dateRange } from '@modules/sales_reconciliation/application/reconciliation'
import type { GraphQLContext } from '@shared/types/context'

import { getCancellationSettlementLedger } from '../../../application/read-models/get-cancellation-settlement-ledger'
import type { CancellationManualReviewInput,CancelUnpaidOrderInput } from '../../../application/use-cases/manage-sale-cancellation.usecase'
import type { RecoverCancellationInput } from '../../../application/use-cases/recover-sale-cancellation.usecase'
import { CancellationError } from '../../../domain/cancellation.policy'
import type {
  CancelSaleInput, CompleteExternalCancellationInput, RegisterCreditNoteInput,
  VerifyProviderSettlementInput, WithdrawSaleCancellationInput
} from '../../../domain/cancellation.types'
import { SaleCancellationRecoveryFactory, SaleCancellationsFactory } from '../../../main/factories/sale-cancellations.factory'

const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
  try { return await run() }
  catch (error) {
    if (error instanceof CancellationError) {
      throw new GraphQLError(error.message, { extensions: { code: error.code } })
    }
    // Existing RefundError and CashError retain their original application codes.
    throw error
  }
}

export const saleCancellationResolvers = {
  Type: {
    StoreOrders: {
      cancellationSummary: (parent: { pCodeRef?: string | null; idStore?: string | null }, _: unknown,
        context: GraphQLContext) => wrap(async () => {
          if (!parent?.pCodeRef) return null
          const actor = authorizedCash(context, 'audit')

          if (parent.idStore !== actor.storeId) {
            throw new GraphQLError('Venta de otro comercio', { extensions: { code: 'FORBIDDEN' } })
          }

          return SaleCancellationsFactory(actor).get(parent.pCodeRef)
        })
    }
  },
  Query: {
    getSaleCancellation: (_: unknown, args: { saleReference: string }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'audit')).get(args.saleReference)),
    /**
     * N8 (D8): este libro de liquidación es un listado OPERATIVO (auditoría de caja/pagos), así que el
     * rango se corta en la zona del comercio. El periodo FISCAL de la devolución (reporte de impuestos) y
     * su fecha contable (accountingDate del diario) siguen en hora legal de Colombia (D-1,
     * TAX_REPORT_TIMEZONE en taxes/infrastructure/tax-report.query.ts).
     */
    getSaleCancellationLedger: (_: unknown, args: {from:string;to:string}, context: GraphQLContext) =>
      wrap(async () => {
        const actor = authorizedCash(context, 'audit')
        const range = dateRange(args.from, args.to, await loadStoreTimezone(actor.storeId))
        const result = await getCancellationSettlementLedger(actor.storeId, range.start, range.endExclusive)

        return { ...result, from:args.from, to:args.to, timezone:range.timezone, currency:'COP' }
      }),
    getSaleCancellationFollowUps: (_: unknown, args: { limit?: number | null }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'audit')).followUps(args.limit ?? 100))
  },
  Mutation: {
    cancelUnpaidSaleOrder: (_: unknown, args: {input:CancelUnpaidOrderInput}, context:GraphQLContext) =>
      wrap(() => {
        const actor=authorizedCash(context,'move')

        authorizedCash(context,'approve')

        return SaleCancellationsFactory(actor).cancelUnpaidOrder(args.input)
      }),
    requestCancellationManualReview: (_:unknown,args:{input:CancellationManualReviewInput},context:GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context,'move')).requestManualReview(args.input)),
    requestFullSaleCancellation: (_: unknown, args: { input: CancelSaleInput }, context: GraphQLContext) =>
      wrap(() => {
        const actor = authorizedCash(context, 'move')

        // A full financial cancellation is more sensitive than an ordinary partial return.
        // Both move and approve must be granted when cash RBAC is enabled.
        authorizedCash(context, 'approve')

        return SaleCancellationsFactory(actor).request(args.input)
      }),
    confirmExternalSaleCancellation: (_: unknown, args: { input: CompleteExternalCancellationInput }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'approve')).confirmExternal(args.input)),
    withdrawPendingSaleCancellation: (_: unknown, args: { input: WithdrawSaleCancellationInput }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'move')).withdraw(args.input)),
    // Conciliación: acción de supervisor; el caso de uso exige que no sea quien confirmó la devolución.
    verifyCancellationProviderSettlement: (_: unknown, args: { input: VerifyProviderSettlementInput }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'approve')).verifyProviderSettlement(args.input)),
    registerCancellationCreditNote: (_: unknown, args: { input: RegisterCreditNoteInput }, context: GraphQLContext) =>
      wrap(() => SaleCancellationsFactory(authorizedCash(context, 'approve')).registerCreditNote(args.input)),
    // Supervisor action for C-01: any approver may resolve it, not only the original cashier.
    recoverStuckSaleCancellation: (_: unknown, args: { input: RecoverCancellationInput }, context: GraphQLContext) =>
      wrap(async () => {
        const actor = authorizedCash(context, 'approve')
        const { outcome, operation } = await SaleCancellationRecoveryFactory(actor).resolve(args.input)

        return { outcome, cancellation: await SaleCancellationsFactory(actor).get(operation.saleReference) }
      })
  }
}
