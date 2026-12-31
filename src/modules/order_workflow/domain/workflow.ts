/**
 * Store-defined workflow for INTERNAL order statuses, Jira-style: which status
 * can follow which, and which statuses are final for the store (locked).
 *
 * Two kinds of statuses, never mixed:
 *  - FINANCIAL: CONCLUIDA (state 4) and RECHAZADA (state 5). They carry money and
 *    accounting consequences and are governed by the sale/cancellation flows,
 *    never by this workflow. The derived DEVUELTAS column is financial too.
 *  - INTERNAL: every other status (seeded ESPERA…LISTOS, which the store owns, or created by it).
 *    Purely operational; the store decides the transitions between them.
 */
export const FINANCIAL_STATES = new Set([4, 5])

export type StatusCategory = 'FINANCIAL' | 'INTERNAL'
export const statusCategory = (state: number): StatusCategory => FINANCIAL_STATES.has(state) ? 'FINANCIAL' : 'INTERNAL'

export type WorkflowStatus = { idStatus: string; name: string; state: number }
export type WorkflowTransition = { fromStatusId: string; toStatusId: string }

export type OrderWorkflow = {
  /** Off: internal statuses move freely (previous behavior). */
  enabled: boolean
  transitions: WorkflowTransition[]
  /** Internal statuses a card cannot leave by drag (final for the store). */
  lockedStatusIds: string[]
  /** Optimistic concurrency: every save increments it. */
  version: number
}

export const EMPTY_WORKFLOW: OrderWorkflow = { enabled: false, transitions: [], lockedStatusIds: [], version: 0 }

export type WorkflowErrorCode =
  | 'WORKFLOW_UNKNOWN_STATUS'
  | 'WORKFLOW_FINANCIAL_STATUS'
  | 'WORKFLOW_SELF_TRANSITION'
  | 'WORKFLOW_DUPLICATE_TRANSITION'
  | 'WORKFLOW_LOCKED_HAS_EXIT'
  | 'WORKFLOW_VERSION_CONFLICT'
  | 'WORKFLOW_STATUS_LOCKED'
  | 'WORKFLOW_TRANSITION_NOT_ALLOWED'
  | 'WORKFLOW_INVALID_INPUT'
  | 'WORKFLOW_STATUS_NAME_TAKEN'
  | 'WORKFLOW_STATUS_IN_USE'
  | 'WORKFLOW_SYSTEM_STATUS'

export class WorkflowError extends Error {
  constructor (readonly code: WorkflowErrorCode, message: string) {
    super(message)
    this.name = 'WorkflowError'
  }
}

const key = (t: WorkflowTransition) => `${t.fromStatusId}→${t.toStatusId}`

/** Rejects any definition that would let the workflow touch money or contradict itself. */
export function validateWorkflow (workflow: Omit<OrderWorkflow, 'version'>, statuses: readonly WorkflowStatus[]): void {
  const byId = new Map(statuses.map(s => [s.idStatus, s]))
  const internal = (id: string, label: string) => {
    const status = byId.get(id)

    if (!status) throw new WorkflowError('WORKFLOW_UNKNOWN_STATUS', `${label}: el estado no existe o está inactivo.`)
    if (statusCategory(status.state) === 'FINANCIAL') {
      throw new WorkflowError('WORKFLOW_FINANCIAL_STATUS',
        `${status.name} es un estado financiero: se gestiona con las ventas y cancelaciones, no con el flujo interno.`)
    }

    return status
  }
  const locked = new Set(workflow.lockedStatusIds)

  for (const id of locked) internal(id, 'Estado bloqueado')
  const seen = new Set<string>()

  for (const t of workflow.transitions) {
    const from = internal(t.fromStatusId, 'Origen')
    const to = internal(t.toStatusId, 'Destino')

    if (from.idStatus === to.idStatus) throw new WorkflowError('WORKFLOW_SELF_TRANSITION', `${from.name} no puede pasar a sí mismo.`)
    if (seen.has(key(t))) throw new WorkflowError('WORKFLOW_DUPLICATE_TRANSITION', `La transición ${from.name} → ${to.name} está repetida.`)
    if (locked.has(from.idStatus)) {
      throw new WorkflowError('WORKFLOW_LOCKED_HAS_EXIT', `${from.name} está bloqueado: no puede tener transiciones de salida.`)
    }
    seen.add(key(t))
  }
}

/**
 * Checks a drag between two statuses. Only INTERNAL → INTERNAL moves are the
 * workflow's business; anything touching a financial status is decided by the
 * financial policy before this is called.
 */
export function assertWorkflowTransition (workflow: OrderWorkflow, from: WorkflowStatus, to: WorkflowStatus): void {
  if (!workflow.enabled) return
  if (statusCategory(from.state) === 'FINANCIAL' || statusCategory(to.state) === 'FINANCIAL') return
  if (from.idStatus === to.idStatus) return
  if (workflow.lockedStatusIds.includes(from.idStatus)) {
    throw new WorkflowError('WORKFLOW_STATUS_LOCKED', `${from.name} es un estado final del flujo: la orden no puede pasar a otro estado interno.`)
  }
  if (!workflow.transitions.some(t => t.fromStatusId === from.idStatus && t.toStatusId === to.idStatus)) {
    throw new WorkflowError('WORKFLOW_TRANSITION_NOT_ALLOWED', `El flujo de la tienda no permite pasar de ${from.name} a ${to.name}.`)
  }
}

/** Internal statuses reachable from `fromStatusId` (for board hints). Null means "any" (workflow off). */
export function allowedTargets (workflow: OrderWorkflow, fromStatusId: string): string[] | null {
  if (!workflow.enabled) return null
  if (workflow.lockedStatusIds.includes(fromStatusId)) return []

  return workflow.transitions.filter(t => t.fromStatusId === fromStatusId).map(t => t.toStatusId)
}
