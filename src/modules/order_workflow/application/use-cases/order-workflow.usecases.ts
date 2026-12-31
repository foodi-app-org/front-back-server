import type { OrderWorkflowRepository } from '../../domain/repositories/order-workflow.repository'
import {
 type OrderWorkflow, validateWorkflow, type WorkflowStatus
} from '../../domain/workflow'

export interface WorkflowStatusReader {
  /** Active statuses of the store. */
  activeStatuses(): Promise<WorkflowStatus[]>
}

export class GetOrderWorkflowUseCase {
  constructor (private readonly repository: OrderWorkflowRepository) {}

  execute (): Promise<OrderWorkflow> { return this.repository.get() }
}

export type SaveOrderWorkflowInput = Omit<OrderWorkflow, 'version'> & { expectedVersion: number }

export class SaveOrderWorkflowUseCase {
  constructor (private readonly repository: OrderWorkflowRepository, private readonly statuses: WorkflowStatusReader) {}

  async execute (input: SaveOrderWorkflowInput, actorId: string): Promise<OrderWorkflow> {
    const definition = {
      enabled: input.enabled === true,
      transitions: input.transitions.map(t => ({ fromStatusId: t.fromStatusId.trim(), toStatusId: t.toStatusId.trim() })),
      lockedStatusIds: [...new Set(input.lockedStatusIds.map(id => id.trim()))]
    }

    validateWorkflow(definition, await this.statuses.activeStatuses())

    return this.repository.save(definition, input.expectedVersion, actorId)
  }
}
