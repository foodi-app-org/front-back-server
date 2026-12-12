import type { Actor } from '@modules/cash_management/application/use-cases/cash-operations'
import { ManageSaleCancellationUseCase } from '../../application/use-cases/manage-sale-cancellation.usecase'
import { RecoverSaleCancellationUseCase } from '../../application/use-cases/recover-sale-cancellation.usecase'
import { SequelizeCancellationReadRepository } from '../../infrastructure/repositories/sequelize-cancellation-read.repository'
import { SequelizeCancellationOperationRepository } from '../../infrastructure/repositories/sequelize-cancellation-operation.repository'
import { RefundsCancellationGateway } from '../../infrastructure/repositories/refunds-cancellation.gateway'

export function SaleCancellationsFactory(actor: Actor) {
  return new ManageSaleCancellationUseCase(
    new SequelizeCancellationReadRepository(actor.storeId),
    new RefundsCancellationGateway(actor),
    new SequelizeCancellationOperationRepository(actor.storeId),
    actor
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
