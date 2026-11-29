import type { OrderWorkflow } from '../workflow'

export interface OrderWorkflowRepository {
  readonly storeId: string
  /** The store's workflow; EMPTY_WORKFLOW when none was saved. */
  get(): Promise<OrderWorkflow>
  /** Replaces the whole definition atomically if the stored version is `expectedVersion`. */
  save(workflow: Omit<OrderWorkflow, 'version'>, expectedVersion: number, actorId: string): Promise<OrderWorkflow>
}
