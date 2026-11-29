/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Flujo interno de estados sobre un tenant SQLite migrado con las migraciones reales:
 * estados propios (siempre internos), flujo con versión optimista y el tablero
 * respetando bloqueos y transiciones sin tocar los estados financieros.
 */
const STORE = 'store-workflow-it'
const actor = { id: 'owner-1', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const lazy = () => ({
  statusTypes: require('../../status_order_types/interfaces/graphql/resolvers/status_order_types.resolver').statusOrderTypesResolvers,
  workflow: require('../interfaces/graphql/resolvers/order-workflow.resolver').orderWorkflowResolvers,
  orders: require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
})
const context = () => ({ restaurant: STORE, User: { id: actor.id, restaurant: { idStore: STORE } }, pubsub: { publish: jest.fn(async () => undefined) } })

type Status = { idStatus: string; name: string; state: number; priority: number }

describe('Flujo interno de estados — integración SQLite', () => {
  let statuses: Status[]
  const byName = (name: string) => statuses.find(s => s.name === name)!
  const reload = async () => {
    statuses = (await lazy().workflow.Query.getOrderWorkflow(null, {}, context())).statuses
  }
  const columns = () => lazy().orders.Query.getOrderBoardColumns(null, {}, context())
  const move = (pCodeRef: string, from: string, to: string) =>
    lazy().orders.Mutation.moveOrderBoardStatus(null, { input: { pCodeRef, expectedStatusId: from, toStatusId: to } }, context())
  const save = (input: Record<string, unknown>) => lazy().workflow.Mutation.saveOrderWorkflow(null, { input }, context())
  const createOrder = async (ref: string, idStatus: string) => {
    await sandbox.db.models.StatusOrder.schema(sandbox.db.tenant).create({ pCodeRef: ref, idStore: STORE, idStatus, pSState: 1, shoppingCartRefCode: `C-${ref}`, totalProductsPrice: 0, payMethodPState: 0 })
  }

  beforeAll(async () => {
    await sandbox.setup()
    await reload()
  })
  afterAll(() => sandbox.teardown())

  it('crear un estado siempre lo deja interno aunque pidan state 4', async () => {
    const result = await lazy().statusTypes.Mutation.createOrderStatusType(null, { data: { name: 'empacando', state: 4, priority: 1, color: '#000000', backgroundColor: '#ffffff' } }, context())
    expect(result).toMatchObject({ success: true, data: { name: 'EMPACANDO', state: 2 } })
    await reload()
    expect(byName('EMPACANDO')).toMatchObject({ category: 'INTERNAL', custom: true })
    expect(byName('CONCLUIDA')).toMatchObject({ category: 'FINANCIAL', custom: false })
  })

  it('no permite nombres del sistema ni duplicados', async () => {
    for (const name of ['CONCLUIDA', 'Empacando']) {
      const result = await lazy().statusTypes.Mutation.createOrderStatusType(null, { data: { name } }, context())
      expect(result.success).toBe(false)
    }
  })

  it('guardar el flujo rechaza transiciones a financieros y controla la versión', async () => {
    const espera = byName('ESPERA').idStatus
    const empacando = byName('EMPACANDO').idStatus
    const bad = await save({ enabled: true, transitions: [{ fromStatusId: espera, toStatusId: byName('CONCLUIDA').idStatus }], lockedStatusIds: [], expectedVersion: 0 })
    expect(bad).toMatchObject({ success: false, code: 'WORKFLOW_FINANCIAL_STATUS' })

    const ok = await save({ enabled: true, transitions: [{ fromStatusId: espera, toStatusId: empacando }], lockedStatusIds: [empacando], expectedVersion: 0 })
    expect(ok).toMatchObject({ success: true, workflow: { enabled: true, version: 1 } })

    const stale = await save({ enabled: false, transitions: [], lockedStatusIds: [], expectedVersion: 0 })
    expect(stale).toMatchObject({ success: false, code: 'WORKFLOW_VERSION_CONFLICT' })
  })

  it('dos guardados simultáneos con la misma versión: uno gana y el otro recibe conflicto', async () => {
    const { version, transitions } = await lazy().workflow.Query.getOrderWorkflow(null, {}, context())
    const locked = [byName('EMPACANDO').idStatus]
    const results = await Promise.all([1, 2].map(() => save({ enabled: true, transitions, lockedStatusIds: locked, expectedVersion: version })))
    expect(results.map(r => r.success).sort()).toEqual([false, true])
    expect(results.find(r => !r.success)).toMatchObject({ code: 'WORKFLOW_VERSION_CONFLICT' })
  })

  it('el tablero expone categoría, bloqueo y destinos', async () => {
    const cols = await columns()
    const empacando = cols.find((c: { id: string }) => c.id === byName('EMPACANDO').idStatus)
    const espera = cols.find((c: { id: string }) => c.id === byName('ESPERA').idStatus)
    expect(empacando).toMatchObject({ category: 'INTERNAL', locked: true, itemsDraggable: true, allowedTargets: [] })
    expect(espera).toMatchObject({ category: 'INTERNAL', locked: false, allowedTargets: [byName('EMPACANDO').idStatus] })
    expect(cols.find((c: { id: string }) => c.id === byName('CONCLUIDA').idStatus)).toMatchObject({ category: 'FINANCIAL' })
  })

  it('el tablero respeta transiciones y bloqueos', async () => {
    const espera = byName('ESPERA').idStatus
    const empacando = byName('EMPACANDO').idStatus
    const proceso = byName('EN PROCESO').idStatus
    await createOrder('WF-1', espera)

    expect(await move('WF-1', espera, proceso)).toMatchObject({ success: false, code: 'WORKFLOW_TRANSITION_NOT_ALLOWED' })
    expect(await move('WF-1', espera, empacando)).toMatchObject({ success: true })
    expect(await move('WF-1', empacando, espera)).toMatchObject({ success: false, code: 'WORKFLOW_STATUS_LOCKED' })
    // A final internal status never blocks the financial flows: rejecting still opens the cancellation.
    expect(await move('WF-1', empacando, byName('RECHAZADA').idStatus)).toMatchObject({ success: false, code: 'REQUIRES_UNPAID_CANCELLATION' })
  })

  it('no permite renombrar un estado propio con un nombre del sistema', async () => {
    await expect(lazy().statusTypes.Mutation.updateOrderStatusType(null, { data: { idStatus: byName('EMPACANDO').idStatus, name: 'Pendiente' } }, context()))
      .rejects.toMatchObject({ extensions: { code: 'WORKFLOW_STATUS_NAME_TAKEN' } })
  })

  it('no elimina un estado con órdenes; sí uno vacío y limpia el flujo', async () => {
    const empacando = byName('EMPACANDO').idStatus
    await expect(lazy().statusTypes.Mutation.deleteOrderStatusType(null, { idStatus: empacando }, context())).rejects.toBeTruthy()
    await expect(lazy().statusTypes.Mutation.deleteOrderStatusType(null, { idStatus: byName('CONCLUIDA').idStatus }, context())).rejects.toBeTruthy()

    const created = await lazy().statusTypes.Mutation.createOrderStatusType(null, { data: { name: 'Revisión' } }, context())
    const id = created.data.idStatus
    const current = (await lazy().workflow.Query.getOrderWorkflow(null, {}, context()))
    await save({ enabled: true, transitions: [...current.transitions, { fromStatusId: byName('ESPERA').idStatus, toStatusId: id }], lockedStatusIds: [empacando], expectedVersion: current.version })
    const before = (await lazy().workflow.Query.getOrderWorkflow(null, {}, context())).version
    await lazy().statusTypes.Mutation.deleteOrderStatusType(null, { idStatus: id }, context())
    const after = await lazy().workflow.Query.getOrderWorkflow(null, {}, context())
    // Removing a status changes the workflow: open editors must reload instead of overwriting.
    expect(after.version).toBe(before + 1)
    const listed = await lazy().statusTypes.Query.getAllOrderStatusTypes(null, {}, context())
    expect(listed.data.some((s: Status) => s.idStatus === id)).toBe(false)
    expect(after.statuses.some((s: Status) => s.idStatus === id)).toBe(false)
    expect(after.transitions.some((t: { toStatusId: string }) => t.toStatusId === id)).toBe(false)
  })

  it('reordenar ignora los financieros', async () => {
    await reload()
    const concluida = byName('CONCLUIDA')
    const result = await lazy().statusTypes.Mutation.updateOrderStatusPriorities(null, { data: [{ idStatus: concluida.idStatus, priority: 0 }, { idStatus: byName('EMPACANDO').idStatus, priority: 0 }] }, context())
    expect(result.success).toBe(true)
    await reload()
    expect(byName('CONCLUIDA').priority).toBe(concluida.priority)
    expect(byName('EMPACANDO').priority).toBe(0)
  })
})
