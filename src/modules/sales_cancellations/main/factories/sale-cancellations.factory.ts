import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import { FiscalRepository } from '@modules/electronic_invoicing/infrastructure/repositories/fiscal.repository'
import type { Transaction } from 'sequelize'

import { ManageSaleCancellationUseCase } from '../../application/use-cases/manage-sale-cancellation.usecase'
import { RecoverSaleCancellationUseCase } from '../../application/use-cases/recover-sale-cancellation.usecase'
import { RefundsCancellationGateway } from '../../infrastructure/repositories/refunds-cancellation.gateway'
import { SequelizeCancellationOperationRepository } from '../../infrastructure/repositories/sequelize-cancellation-operation.repository'
import { SequelizeCancellationReadRepository } from '../../infrastructure/repositories/sequelize-cancellation-read.repository'

export function SaleCancellationsFactory(actor: Actor) {
  return new ManageSaleCancellationUseCase(
    new SequelizeCancellationReadRepository(actor.storeId),
    new RefundsCancellationGateway(actor),
    new SequelizeCancellationOperationRepository(actor.storeId),
    actor,
    (refundId, reference, transaction) => new FiscalRepository(actor.storeId).claimExternalNote(refundId, reference, Date.now(), transaction as Transaction)
  )
}

export function SaleCancellationRecoveryFactory(actor: Actor) {
  return new RecoverSaleCancellationUseCase(
    new SequelizeCancellationReadRepository(actor.storeId),
    new RefundsCancellationGateway(actor),
    new SequelizeCancellationOperationRepository(actor.storeId),
    actor
  )
}
