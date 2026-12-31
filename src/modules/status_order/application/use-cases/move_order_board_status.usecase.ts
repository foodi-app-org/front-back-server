import type { MoveOrderBoardCommand, OrderBoardRepository } from '../../domain/repositories/order-board.repository'
import { OrderBoardError } from '../../domain/repositories/order-board.repository'

/**
 * Caso de uso: cambiar solo la ubicación operacional de una tarjeta.
 * Nunca actualiza orders_statuses.idStatus, pSState, pago, stock o reembolso.
 */
export class MoveOrderBoardStatusUseCase {
  constructor(private readonly repository: OrderBoardRepository) {}

  async execute(input: MoveOrderBoardCommand) {
    const command = {
      ...input,
      pCodeRef: input.pCodeRef?.trim(),
      expectedStatusId: input.expectedStatusId?.trim(),
      toStatusId: input.toStatusId?.trim(),
      abovePCodeRef: input.abovePCodeRef?.trim() || null,
      belowPCodeRef: input.belowPCodeRef?.trim() || null
    }

    if (!command.storeId || !command.actorId || !command.pCodeRef ||
        !command.expectedStatusId || !command.toStatusId) {
      throw new OrderBoardError('INVALID_INPUT', 'Código de orden, usuario y estados requeridos.')
    }
    if (command.pCodeRef.length > 100 || command.expectedStatusId.length > 36 || command.toStatusId.length > 36 ||
        (command.abovePCodeRef?.length ?? 0) > 100 || (command.belowPCodeRef?.length ?? 0) > 100) {
      throw new OrderBoardError('INVALID_INPUT', 'Los identificadores exceden el tamaño permitido.')
    }
    if ([command.abovePCodeRef, command.belowPCodeRef].includes(command.pCodeRef) ||
        (command.abovePCodeRef && command.abovePCodeRef === command.belowPCodeRef)) {
      throw new OrderBoardError('INVALID_INPUT', 'La posición indicada no es válida.')
    }

    return this.repository.move(command)
  }
}
