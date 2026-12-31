import { buildBoardColumns } from '../../../status_order/domain/services/order-board-policy'
import {
 allowedTargets, assertWorkflowTransition, EMPTY_WORKFLOW, statusCategory, validateWorkflow, WorkflowError
} from '../workflow'

const S = {
  espera: { idStatus: 'e', name: 'ESPERA', state: 0 },
  proceso: { idStatus: 'p', name: 'EN PROCESO', state: 3 },
  empacando: { idStatus: 'k', name: 'EMPACANDO', state: 2 },
  concluida: { idStatus: 'c', name: 'CONCLUIDA', state: 4 },
  rechazada: { idStatus: 'r', name: 'RECHAZADA', state: 5 }
}
const all = Object.values(S)
const code = (fn: () => void) => { try { fn()

 return null } catch (e) { return (e as WorkflowError).code } }

describe('order workflow (dominio)', () => {
  it('clasifica CONCLUIDA y RECHAZADA como financieros', () => {
    expect([0, 1, 2, 3, 4, 5].map(statusCategory)).toEqual(['INTERNAL', 'INTERNAL', 'INTERNAL', 'INTERNAL', 'FINANCIAL', 'FINANCIAL'])
  })

  it('valida un flujo correcto', () => {
    expect(code(() => validateWorkflow({ enabled: true, transitions: [{ fromStatusId: 'e', toStatusId: 'p' }, { fromStatusId: 'p', toStatusId: 'k' }], lockedStatusIds: ['k'] }, all))).toBeNull()
  })

  it.each([
    ['estado desconocido', { transitions: [{ fromStatusId: 'x', toStatusId: 'p' }], lockedStatusIds: [] }, 'WORKFLOW_UNKNOWN_STATUS'],
    ['transición a financiero', { transitions: [{ fromStatusId: 'p', toStatusId: 'c' }], lockedStatusIds: [] }, 'WORKFLOW_FINANCIAL_STATUS'],
    ['bloquear un financiero', { transitions: [], lockedStatusIds: ['r'] }, 'WORKFLOW_FINANCIAL_STATUS'],
    ['a sí mismo', { transitions: [{ fromStatusId: 'p', toStatusId: 'p' }], lockedStatusIds: [] }, 'WORKFLOW_SELF_TRANSITION'],
    ['duplicada', { transitions: [{ fromStatusId: 'e', toStatusId: 'p' }, { fromStatusId: 'e', toStatusId: 'p' }], lockedStatusIds: [] }, 'WORKFLOW_DUPLICATE_TRANSITION'],
    ['bloqueado con salida', { transitions: [{ fromStatusId: 'k', toStatusId: 'p' }], lockedStatusIds: ['k'] }, 'WORKFLOW_LOCKED_HAS_EXIT']
  ])('rechaza %s', (_label, def, expected) => {
    expect(code(() => validateWorkflow({ enabled: true, ...def }, all))).toBe(expected)
  })

  const wf = { enabled: true, transitions: [{ fromStatusId: 'e', toStatusId: 'p' }], lockedStatusIds: ['k'], version: 3 }

  it('apagado: todo movimiento interno es libre', () => {
    expect(code(() => assertWorkflowTransition(EMPTY_WORKFLOW, S.proceso, S.espera))).toBeNull()
    expect(allowedTargets(EMPTY_WORKFLOW, 'e')).toBeNull()
  })

  it('activo: solo las transiciones definidas', () => {
    expect(code(() => assertWorkflowTransition(wf, S.espera, S.proceso))).toBeNull()
    expect(code(() => assertWorkflowTransition(wf, S.proceso, S.espera))).toBe('WORKFLOW_TRANSITION_NOT_ALLOWED')
    expect(code(() => assertWorkflowTransition(wf, S.empacando, S.espera))).toBe('WORKFLOW_STATUS_LOCKED')
  })

  it('nunca decide sobre estados financieros (los gobierna la política financiera)', () => {
    expect(code(() => assertWorkflowTransition(wf, S.empacando, S.concluida))).toBeNull()
    expect(code(() => assertWorkflowTransition(wf, S.concluida, S.proceso))).toBeNull()
  })

  it('allowedTargets refleja el flujo', () => {
    expect(allowedTargets(wf, 'e')).toEqual(['p'])
    expect(allowedTargets(wf, 'k')).toEqual([])
  })

  it('el tablero marca categoría, bloqueo y destinos', () => {
    const rows = all.map((s, i) => ({ ...s, priority: i }))
    const columns = buildBoardColumns(rows, wf)
    const byId = Object.fromEntries(columns.map(c => [c.id, c]))

    expect(byId.c).toMatchObject({ category: 'FINANCIAL', locked: false, allowedTargets: null })
    expect(byId.k).toMatchObject({ category: 'INTERNAL', locked: true, itemsDraggable: true, allowedTargets: [] })
    expect(byId.e).toMatchObject({ category: 'INTERNAL', locked: false, itemsDraggable: true, allowedTargets: ['p'] })
    expect(byId.REFUNDED).toMatchObject({ category: 'FINANCIAL' })
    const firstFinancial = columns.findIndex(c => c.category === 'FINANCIAL')

    expect(columns.slice(firstFinancial).every(c => c.category === 'FINANCIAL')).toBe(true)
  })
})
