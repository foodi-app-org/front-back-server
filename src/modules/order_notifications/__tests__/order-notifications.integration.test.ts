/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import {
 type DeliveryResult,EXPIRES_MS, GRACE_MS, SENDING_LEASE_MS
} from '../domain/notification-policy'

const STORE = '5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b'
const OWNER = '6c1b5d2f-8e43-4a97-8b22-3d4e5f6a7b8c'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

/** Transición, intención y envío sobre la base real migrada; solo WhatsApp es simulado. */
describe('avisos de seguimiento (integración)', () => {
  type Row = { id: string, status: string, reason: string | null, origin: string, attempts: number, toStatusId: string, message: string | null }
  const context = { restaurant: STORE, User: { id: OWNER, restaurant: { idStore: STORE } }, access: undefined as unknown }
  const sent: Array<{ phone: string, message: string }> = []
  let results: DeliveryResult[] = []
  let state = 'CONNECTED'
  let clock = 0
  let counter = 0
  let stages: string[]
  let financial: string
  let clientId: string
  const api = () => require('../interfaces/graphql/resolvers/order-notifications.resolver').orderNotificationsResolvers
  const orders = () => require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
  const repository = () => new (require('../infrastructure/repositories/sequelize-order-notifications.repository').SequelizeOrderNotificationsRepository)(STORE)
  const query = async <T>(sql: string): Promise<T[]> => (await sandbox.db.connect().query(sql))[0] as T[]
  const table = (name: string) => sandbox.db.connect().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."${name}"` : `"${sandbox.db.tenant}.${name}"`
  const rowsOf = (ref: string) => query<Row>(`SELECT "id","status","reason","origin","attempts","toStatusId","message" FROM ${table('order_notifications')} WHERE "pCodeRef"='${ref}' ORDER BY "createdAtMs","id"`)
  const move = (ref: string, from: string, to: string) => orders().Mutation.moveOrderBoardStatus(null, { input: { pCodeRef: ref, expectedStatusId: from, toStatusId: to } }, context)
  const newClient = async (values: Record<string, unknown> = {}): Promise<string> => {
    const client = await sandbox.db.models.Client.schema(sandbox.db.tenant).create({
      idStore: STORE, clientName: 'Ana', clientLastName: '', clientNumber: '3001234567', clState: 1, gender: 1, ccClient: `cc-${++counter}`, email: `c${counter}@test.local`, default: false, ...values
    } as never)

    return (client as unknown as { get: (key: string) => string }).get('cliId')
  }
  const newOrder = async (client: string | null = clientId): Promise<string> => {
    const { seedSale } = require('../../status_order/__tests__/support/seed-sale')
    const ref = `NT-${++counter}`

    await seedSale(STORE, { pCodeRef: ref, idStatus: stages[0], clientId: client, totalProductsPrice: 10_000, netTotal: 10_000 })

    return ref
  }
  const channel = {
    state: async () => ({ state, sessionId: state === 'CONNECTED' ? 's1' : null }),
    send: async (_session: string, phone: string, message: string) => { sent.push({ phone, message })

 return results.shift() ?? 'OK' }
  }
  const dispatch = (overrides: Record<string, unknown> = {}) => require('../application/dispatch-notifications').dispatchDue({
    repository: repository(), channel, isRefunded: async () => false, allow: () => true, onChanged: () => undefined, now: () => Date.now() + clock, ...overrides
  })
  const service = () => new (require('../application/order-notifications.service').OrderNotificationsService)({
    repository: repository(), channel, isRefunded: async () => false, allowManual: () => true
  })
  const enable = (enabled: boolean) => repository().setEnabled(enabled, OWNER, (all: Array<{ statusId: string }>) => all.map(stage => ({ statusId: stage.statusId, enabled: true, template: null })))
  const setStage = (statusId: string, enabled: boolean, template: string | null = 'Hola, {nombre_cliente}: {codigo_pedido}') => repository().saveStage({ statusId, enabled, template }, OWNER)

  beforeAll(async () => {
    await sandbox.setup()
    const { fullPermissions } = require('../../../shared/infrastructure/authorization/permission-catalog')

    context.access = { idStore: STORE, userId: OWNER, isOwner: true, eId: null, role: null, permissions: fullPermissions() }
    const all = await query<{ idStatus: string, state: number }>(`SELECT "idStatus","state" FROM ${table('order_status_types')} ORDER BY "priority"`)

    stages = all.filter(status => ![4, 5].includes(Number(status.state))).map(status => status.idStatus)
    financial = all.find(status => Number(status.state) === 4)!.idStatus
    clientId = await newClient()
  })
  afterAll(() => sandbox.teardown())
  beforeEach(async () => {
    sent.length = 0; results = []; state = 'CONNECTED'; clock = GRACE_MS + 1000
    await query(`DELETE FROM ${table('order_notifications')}`)
    if ((await repository().settings()).configured) { await enable(true); for (const stage of stages) await setStage(stage, true) }
  })

  it('nace apagado: mover no registra nada, y encenderlo no avisa de cambios anteriores', async () => {
    expect((await repository().settings()).configured).toBe(false)
    expect((await service().settings()).enabled).toBe(false)
    // Un mensaje editado antes de activar se conserva y no apaga las demás etapas.
    await service().updateStage({ statusId: stages[1], template: 'Propio {codigo_pedido}' }, OWNER)
    expect((await service().settings()).stages[1]).toMatchObject({ enabled: true, template: 'Propio {codigo_pedido}' })
    const ref = await newOrder()

    expect((await move(ref, stages[0], stages[1])).success).toBe(true)
    const activated = await service().setEnabled(true, OWNER)
    expect(activated.stages.map(stage => stage.enabled)).toEqual([false, true, true, true])
    expect(activated.stages[1].template).toBe('Propio {codigo_pedido}')
    await dispatch()
    expect(await rowsOf(ref)).toHaveLength(0)
    expect(sent).toHaveLength(0)
  })

  it('avisa una sola vez por transición, con el mensaje de la etapa y sin guardar el texto ni el número', async () => {
    const ref = await newOrder()
    const moved = await move(ref, stages[0], stages[1])

    expect(orders() && api().OrderBoardMoveResult.notification(moved.data)).toMatchObject({ status: 'PENDING', recipientTail: '4567', statusId: stages[1] })
    await dispatch({ now: () => Date.now() })
    expect(sent).toHaveLength(0)
    await Promise.all([dispatch(), dispatch(), dispatch()])
    await dispatch()
    expect(sent).toEqual([{ phone: '573001234567', message: `Hola, Ana: ${ref}` }])
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SENT', message: null, attempts: 1 }])
  })

  it('varios movimientos seguidos producen un solo aviso, el de la última etapa', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1]); await move(ref, stages[1], stages[2]); await move(ref, stages[2], stages[1])
    await dispatch()
    expect(sent).toHaveLength(1)
    expect((await rowsOf(ref)).map(row => row.status).sort()).toEqual(['OBSOLETE', 'OBSOLETE', 'SENT'])
  })

  it('volver a una etapa ya avisada es otra transición', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1]); await dispatch()
    await move(ref, stages[1], stages[0]); await dispatch()
    await move(ref, stages[0], stages[1]); await dispatch()
    expect(sent).toHaveLength(3)
  })

  it('una transición rechazada y un reordenamiento no avisan', async () => {
    const ref = await newOrder()

    expect((await move(ref, stages[2], stages[1])).success).toBe(false)
    await move(ref, stages[0], stages[0])
    expect(await rowsOf(ref)).toHaveLength(0)
  })

  it('dos personas mueven el mismo pedido: una gana y sale un aviso', async () => {
    const ref = await newOrder()
    const outcome = await Promise.all([move(ref, stages[0], stages[1]), move(ref, stages[0], stages[2])])

    expect(outcome.filter(result => result.success)).toHaveLength(1)
    await dispatch()
    expect(sent).toHaveLength(1)
  })

  it('una etapa apagada no avisa y retira lo pendiente; volver a una columna financiera tampoco avisa', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await setStage(stages[1], false)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason: 'SETTINGS_OFF' }])
    const other = await newOrder()

    await move(other, stages[0], stages[1])
    expect(await rowsOf(other)).toHaveLength(0)
    await setStage(financial, true)
    await move(other, stages[1], financial)
    expect(await rowsOf(other)).toHaveLength(0)
  })

  it('apagar el general conserva las etapas y descarta lo que no ha salido', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await enable(false)
    await enable(true)
    await dispatch()
    expect(sent).toHaveLength(0)
    expect((await repository().settings()).stages.find((stage: { statusId: string }) => stage.statusId === stages[1])).toMatchObject({ enabled: true, template: 'Hola, {nombre_cliente}: {codigo_pedido}' })
  })

  it('«No avisar» gana mientras no haya salido; después informa que ya salió', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    expect((await api().Mutation.cancelOrderNotification(null, { id }, context)).success).toBe(true)
    await dispatch()
    expect(sent).toHaveLength(0)
    await move(ref, stages[1], stages[2]); await dispatch()
    const last = (await rowsOf(ref)).find(row => row.status === 'SENT')!

    expect(await api().Mutation.cancelOrderNotification(null, { id: last.id }, context)).toMatchObject({ success: false, code: 'ALREADY_SENT' })
  })

  it.each([
    ['sin cliente', async () => null, 'NO_CLIENT'],
    ['cliente genérico', async () => STORE, 'NO_CLIENT'],
    ['número inválido', async () => newClient({ clientNumber: '12' }), 'INVALID_PHONE']
  ])('%s: registra por qué no se avisó', async (_name, client, reason) => {
    const ref = await newOrder(await client())

    expect((await move(ref, stages[0], stages[1])).success).toBe(true)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason }])
  })

  it('el cliente que no quiere avisos no los recibe, ni automáticos ni manuales, también si lo pide con uno pendiente', async () => {
    const ref = await newOrder(await newClient())

    await move(ref, stages[0], stages[1])
    await service().setOptOut(ref, true, OWNER)
    await dispatch()
    expect(sent).toHaveLength(0)
    await expect(service().send({ pCodeRef: ref, stageId: stages[1], requestId: 'request-optout-0001' }, OWNER)).rejects.toMatchObject({ code: 'OPTED_OUT' })
    await service().setOptOut(ref, false, OWNER)
    expect((await service().preview(ref)).blockedCode).toBeNull()
  })

  it('WhatsApp desconectado: el pedido se mueve, el aviso espera sin gastar intentos y sale al volver', async () => {
    const ref = await newOrder()

    state = 'DISCONNECTED'
    expect((await move(ref, stages[0], stages[1])).success).toBe(true)
    await dispatch()
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING', reason: 'NOT_CONNECTED', attempts: 0 }])
    state = 'CONNECTED'; clock += 120_000
    await dispatch()
    expect(sent).toHaveLength(1)
  })

  it('pasada una hora ya no informa: no se envía', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    clock = EXPIRES_MS + 1000
    await dispatch()
    expect(sent).toHaveLength(0)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'OBSOLETE', reason: 'EXPIRED' }])
  })

  it('reintenta lo que no salió; un resultado dudoso nunca se reenvía', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    results = ['SERVICE_UNAVAILABLE', 'UNCONFIRMED']
    await dispatch(); clock += 60_000; await dispatch(); clock += 600_000; await dispatch()
    expect(sent).toHaveLength(2)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'UNCONFIRMED', reason: 'NO_CONFIRMATION', attempts: 2 }])
  })

  it('el proceso muere enviando: al volver queda sin confirmar, no se reenvía', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    expect((await repository().claim(id, false, Date.now() + clock)).kind).toBe('SEND')
    clock += SENDING_LEASE_MS + 1000
    await dispatch()
    expect(sent).toHaveLength(0)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'UNCONFIRMED', reason: 'INTERRUPTED' }])
  })

  it('pedido devuelto por completo: no se avisa', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await dispatch({ isRefunded: async () => true })
    expect(await rowsOf(ref)).toMatchObject([{ status: 'OBSOLETE', reason: 'ORDER_CLOSED' }])
  })

  it('manual con la automatización apagada: un envío por solicitud aunque se repita, y reemplaza al pendiente', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const input = { pCodeRef: ref, stageId: stages[1], requestId: 'request-manual-00001' }
    const [first, second] = await Promise.all([service().send(input, OWNER), service().send(input, OWNER)])

    expect(second.id).toBe(first.id)
    await enable(false)
    await dispatch()
    expect(sent).toHaveLength(1)
    expect((await rowsOf(ref)).map(row => `${row.origin}:${row.status}`).sort()).toEqual(['AUTO:SKIPPED', 'MANUAL:SENT'])
  })

  it('manual: exige la etapa que se mostró y WhatsApp conectado', async () => {
    const ref = await newOrder()
    const input = { pCodeRef: ref, stageId: stages[1], requestId: 'request-manual-00002' }

    await expect(service().send(input, OWNER)).rejects.toMatchObject({ code: 'STAGE_CHANGED' })
    state = 'DISCONNECTED'
    await expect(service().send({ ...input, stageId: stages[0] }, OWNER)).rejects.toMatchObject({ code: 'CHANNEL_NOT_READY' })
  })

  it('un fallo al registrar el aviso no impide mover el pedido', async () => {
    const ref = await newOrder()
    const { SequelizeOrderNotificationModel } = require('../infrastructure/db/sequelize/models/sequelize-order-notification.models')
    const spy = jest.spyOn(SequelizeOrderNotificationModel, 'schema').mockImplementation(() => { throw new Error('disco lleno') })
    const result = await move(ref, stages[0], stages[1])

    spy.mockRestore()
    expect(result).toMatchObject({ success: true, data: { toStatusId: stages[1] } })
    expect(await rowsOf(ref)).toHaveLength(0)
  })

  it('mover con avisos no toca importes, inventario, caja ni contabilidad', async () => {
    const ref = await newOrder()
    const tables = (await query<{ name: string }>(sandbox.db.connect().getDialect() === 'postgres'
      ? `SELECT table_name AS "name" FROM information_schema.tables WHERE table_schema='${sandbox.db.tenant}'`
      : `SELECT replace("name", '${sandbox.db.tenant}.', '') AS "name" FROM sqlite_master WHERE type='table' AND "name" LIKE '${sandbox.db.tenant}.%'`)).map(item => item.name)
      .filter(name => !/^order_notif|^sale_board_history|^sale_index/.test(name))
    const snapshot = async () => {
      const all: Record<string, unknown> = {}

      for (const name of tables) all[name] = await query(`SELECT count(*) AS "n" FROM ${table(name)}`)
      all.amounts = await query(`SELECT "netTotal","idStatus","pSState" FROM ${table('sale_index')} WHERE "pCodeRef"='${ref}'`)

      return all
    }
    const before = await snapshot()

    await move(ref, stages[0], stages[1]); await dispatch()
    expect(sent).toHaveLength(1)
    expect(await snapshot()).toEqual(before)
  })

  it('eliminar la etapa la silencia y conserva su mensaje', async () => {
    const { silenceRemovedStage } = require('../infrastructure/repositories/record-stage-change')
    const { SequelizeCashRepository } = require('../../cash_management/infrastructure/repositories/sequelize-cash.repository')

    await new SequelizeCashRepository(STORE).transaction((tx: unknown) => silenceRemovedStage(STORE, tx, stages[2]))
    expect((await repository().settings()).stages.find((stage: { statusId: string }) => stage.statusId === stages[2])).toMatchObject({ enabled: false, template: expect.stringContaining('{codigo_pedido}') })
  })

  it('configurar exige permiso sobre WhatsApp; enviar a mano, poder usarlo', async () => {
    const limited = { ...context, access: { ...(context.access as object), isOwner: false, permissions: { orders: ['read', 'update'], settings: ['update'] } } }

    await expect(api().Mutation.setOrderNotificationsEnabled(null, { enabled: false }, limited)).rejects.toThrow()
    await expect(api().Mutation.sendOrderNotification(null, { pCodeRef: 'x', stageId: 'x', requestId: 'request-limited-0001' }, limited)).rejects.toThrow()
    expect((await repository().settings()).enabled).toBe(true)
  })

  it('un comercio no ve ni opera los avisos de otro', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const { SequelizeOrderNotificationsRepository } = require('../infrastructure/repositories/sequelize-order-notifications.repository')

    await expect(new SequelizeOrderNotificationsRepository('store-otro').latest([ref])).rejects.toThrow()
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING' }])
  })

  it('la migración es repetible y no pierde datos', async () => {
    const { up } = require('../infrastructure/db/sequelize/migrations/ddl/20261224210000-order-notifications')
    const before = await repository().settings()

    await up(sandbox.db.connect().getQueryInterface(), sandbox.db.tenant)
    expect(await repository().settings()).toEqual(before)
  })
})
