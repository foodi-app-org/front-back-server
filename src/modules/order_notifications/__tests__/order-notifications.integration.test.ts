/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'
import {
 type DeliveryResult,EXPIRES_MS, GRACE_MS, SENDING_LEASE_MS
} from '../domain/notification-policy'

const STORE = '5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b'
const OWNER = '6c1b5d2f-8e43-4a97-8b22-3d4e5f6a7b8c'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

/** El mismo WhatsApp simulado para el servicio, los resolvers y el despachador. */
let mockChannel: unknown

jest.mock('../infrastructure/whatsapp-channel', () => ({ whatsappChannel: () => mockChannel }))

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
  /** Ajustes de un comercio recién migrado, antes de que alguna prueba los active. */
  let initial: { configured: boolean }
  const api = () => require('../interfaces/graphql/resolvers/order-notifications.resolver').orderNotificationsResolvers
  const orders = () => require('../../status_order/interfaces/graphql/resolvers/order.resolver').orderResolvers
  const repository = () => new (require('../infrastructure/repositories/sequelize-order-notifications.repository').SequelizeOrderNotificationsRepository)(STORE)
  const query = async <T>(sql: string): Promise<T[]> => (await sandbox.db.connect().query(sql))[0] as T[]
  const table = (name: string) => sandbox.db.connect().getDialect() === 'postgres' ? `"${sandbox.db.tenant}"."${name}"` : `"${sandbox.db.tenant}.${name}"`
  const rowsOf = (ref: string) => query<Row>(`SELECT "id","status","reason","origin","attempts","toStatusId","message" FROM ${table('order_notifications')} WHERE "pCodeRef"='${ref}' ORDER BY "createdAtMs","id"`)
  const timesOf = async (id: string) => (await query<{ nextAttemptAtMs: number, updatedAtMs: number }>(`SELECT "nextAttemptAtMs","updatedAtMs" FROM ${table('order_notifications')} WHERE "id"='${id}'`))[0]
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

  mockChannel = channel
  const dispatch = (overrides: Record<string, unknown> = {}) => require('../application/dispatch-notifications').dispatchDue({
    repository: repository(), channel, isRefunded: async () => false, onChanged: () => undefined, now: () => Date.now() + clock, ...overrides
  })
  const service = () => new (require('../application/order-notifications.service').OrderNotificationsService)({
    repository: repository(), channel, isRefunded: async () => false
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
    initial = await repository().settings()
  })
  afterAll(() => sandbox.teardown())
  beforeEach(async () => {
    sent.length = 0; results = []; state = 'CONNECTED'; clock = GRACE_MS + 1000
    await query(`DELETE FROM ${table('order_notifications')}`)
    await enable(true)
    for (const stage of stages) await setStage(stage, true)
  })

  it('nace apagado: mover no registra nada, y encenderlo no avisa de cambios anteriores', async () => {
    expect(initial.configured).toBe(false)
    await query(`DELETE FROM ${table('order_notification_settings')}`)
    await query(`DELETE FROM ${table('order_notification_stages')}`)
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
    const [created] = await query<{ createdAtMs: number, nextAttemptAtMs: number }>(`SELECT "createdAtMs","nextAttemptAtMs" FROM ${table('order_notifications')} WHERE "pCodeRef"='${ref}'`)

    expect(Number(created.nextAttemptAtMs) - Number(created.createdAtMs)).toBe(5_000)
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

  it('«Enviar ahora» sale sin esperar el margen, una sola vez y solo ese aviso', async () => {
    const [ref, other] = [await newOrder(), await newOrder()]
    const now = () => dispatch({ now: () => Date.now() })
    const sendNow = (id: string) => api().Mutation.sendOrderNotificationNow(null, { id }, context)

    await move(ref, stages[0], stages[1]); await move(other, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    await now()
    expect(sent).toHaveLength(0)
    expect(await sendNow(id)).toMatchObject({ success: true, notification: { status: 'PENDING', sendInMs: 0 } })
    expect((await sendNow(id)).success).toBe(true)
    await now(); await now()
    expect(sent).toHaveLength(1)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SENT' }])
    expect(await rowsOf(other)).toMatchObject([{ status: 'PENDING' }])
    expect(await sendNow(id)).toMatchObject({ success: false, code: 'ALREADY_SENT' })
    expect(await sendNow('no-existe')).toMatchObject({ success: false, code: 'NOT_FOUND' })
  })

  it('«Enviar ahora» no revive un aviso evitado ni envía el de una etapa que ya cambió', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    await service().cancel(id)
    expect(await api().Mutation.sendOrderNotificationNow(null, { id }, context)).toMatchObject({ success: false, code: 'NOT_PENDING' })
    await move(ref, stages[1], stages[2])
    const pending = (await rowsOf(ref)).find(row => row.status === 'PENDING')!

    await service().sendNow(pending.id)
    expect((await timesOf(pending.id)).nextAttemptAtMs).toBeLessThanOrEqual(Date.now())
    await move(ref, stages[2], stages[1])
    await dispatch({ now: () => Date.now() })
    expect(sent).toHaveLength(0)
    expect((await rowsOf(ref)).find(row => row.id === pending.id)).toMatchObject({ status: 'OBSOLETE', reason: 'MOVED' })
  })

  it('«Enviar ahora» sale por el despachador real antes de que venza el margen, y avisa a las demás pantallas', async () => {
    const { startOrderNotifications } = require('../infrastructure/dispatcher')
    const quiet = { publish: async () => undefined }
    const publish = jest.fn(async (_topic: string, _event: unknown) => undefined)
    const stop = startOrderNotifications(quiet)

    try {
      const [ref, other] = [await newOrder(), await newOrder()]

      await move(ref, stages[0], stages[1]); await move(other, stages[0], stages[1])
      const [{ id }] = await rowsOf(ref)

      expect(await api().Mutation.sendOrderNotificationNow(null, { id }, { ...context, pubsub: { publish } })).toMatchObject({ success: true })
      expect(publish.mock.calls.map(call => call[1])).toEqual([expect.objectContaining({ eventType: 'ORDERS', pCodeRefs: [ref] })])
      const limit = Date.now() + GRACE_MS / 3

      while (!sent.length && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 50))
      expect(sent).toHaveLength(1)
      await stop()
      expect(await rowsOf(ref)).toMatchObject([{ status: 'SENT' }])
      expect(await rowsOf(other)).toMatchObject([{ status: 'PENDING', attempts: 0 }])
    } finally { await stop() }
  })

  it('«Enviar ahora» sin WhatsApp conectado lo dice y deja el aviso intacto; si ya no está por enviar, dice eso', async () => {
    const [ref, gone] = [await newOrder(), await newOrder()]

    await move(ref, stages[0], stages[1]); await move(gone, stages[0], stages[1])
    const [[{ id }], [{ id: skipped }]] = [await rowsOf(ref), await rowsOf(gone)]
    const before = await timesOf(id)

    await service().cancel(skipped)
    for (state of ['DISCONNECTED', 'LOCKED']) {
      await expect(service().sendNow(id)).rejects.toMatchObject({ code: 'CHANNEL_NOT_READY' })
      await expect(service().sendNow(skipped)).rejects.toMatchObject({ code: 'NOT_PENDING' })
      await expect(service().sendNow('no-existe')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    }
    expect(await timesOf(id)).toEqual(before)
  })

  it('«Enviar ahora» no salta la espera de un reintento ni gasta sus intentos', async () => {
    const [failed, deferred] = [await newOrder(), await newOrder()]

    await move(failed, stages[0], stages[1])
    results = ['SERVICE_UNAVAILABLE']
    await dispatch()
    await move(deferred, stages[0], stages[1])
    state = 'DISCONNECTED'
    await dispatch()
    state = 'CONNECTED'
    for (const [ref, attempts, reason] of [[failed, 1, 'SERVICE_DOWN'], [deferred, 0, 'NOT_CONNECTED']] as const) {
      const [row] = await rowsOf(ref)
      const before = await timesOf(row.id)

      expect(row).toMatchObject({ status: 'PENDING', attempts, reason })
      for (let press = 0; press < 3; press++) await expect(service().sendNow(row.id)).rejects.toMatchObject({ code: 'RETRYING', message: 'WhatsApp no respondió antes. El aviso se reintentará solo.' })
      expect(await timesOf(row.id)).toEqual(before)
    }
  })

  it.each(['SENDING', 'SENT', 'UNCONFIRMED', 'FAILED', 'SKIPPED', 'OBSOLETE'])('adelantar no cambia nada en un aviso %s', async status => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    await query(`UPDATE ${table('order_notifications')} SET "status"='${status}' WHERE "id"='${id}'`)
    const before = await timesOf(id)

    expect(await repository().expedite(id, Date.now() + 5)).toMatchObject({ id, status })
    expect(await timesOf(id)).toEqual(before)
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
    const changed: string[] = []
    const onChanged = (refs: string[]) => { changed.push(...refs) }

    await dispatch({ onChanged })
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING', reason: 'NOT_CONNECTED', attempts: 0 }])
    expect(changed).toEqual([ref])
    clock += 3_500
    await dispatch({ onChanged })
    expect(changed).toEqual([ref])
    state = 'CONNECTED'; clock += 3_500
    await dispatch()
    expect(sent).toHaveLength(1)
  })

  it('sin WhatsApp, el aviso más reciente fija la espera aunque haya más de un lote de avisos viejos delante', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    for (let n = 0; n < 51; n++) {
      await query(`INSERT INTO ${table('order_notifications')} ("id","dedupeKey","pCodeRef","toStatusId","stageName","actorId","origin","status","attempts","createdAtMs","nextAttemptAtMs","updatedAtMs")
        SELECT 'viejo-${n}','viejo-${n}','V-${n}',"toStatusId","stageName","actorId","origin","status","attempts","createdAtMs" - 1800000,"nextAttemptAtMs" - 1800000,"updatedAtMs" FROM ${table('order_notifications')} WHERE "id"='${id}'`)
    }
    state = 'DISCONNECTED'
    const at = Date.now() + clock

    await dispatch({ now: () => at })
    for (const row of [id, 'viejo-0', 'viejo-50']) expect(Number((await timesOf(row)).nextAttemptAtMs)).toBe(at + 3_000)
  })

  it('aplazar sin avisos vencidos no calcula ninguna espera ni anuncia nada', async () => {
    const retryMs = jest.fn(() => 3_000)

    expect(await repository().deferDue(Date.now(), retryMs, 'NOT_CONNECTED')).toEqual([])
    expect(retryMs).not.toHaveBeenCalled()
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

  // --- Lo que ocurre mientras un aviso está en envío ---

  /** Envía lo que toca; el primer envío no sale (con certeza) y mientras tanto ocurre `work`. */
  const rejectWhile = async (work: () => Promise<unknown>) => {
    let first = true
    let failure: unknown = null

    await dispatch({ channel: { ...channel, send: async (session: string, phone: string, message: string) => {
      if (!first) return channel.send(session, phone, message)
      first = false
      // El despacho trata un error de `send` como resultado dudoso: se guarda para que falle la prueba.
      await work().catch(error => { failure = error })

      return 'SERVICE_UNAVAILABLE'
    } } })
    if (failure) throw failure
  }
  const models = () => require('../infrastructure/db/sequelize/models/sequelize-order-notification.models')
  const manual = (ref: string, requestId: string, stageId = stages[1]) => ({ pCodeRef: ref, stageId, requestId })

  it('el pedido sale y vuelve a la etapa durante un envío fallido: solo llega el aviso del último movimiento', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(async () => { await move(ref, stages[1], stages[2]); await move(ref, stages[2], stages[1]) })
    expect((await rowsOf(ref)).map(row => `${row.status}:${row.reason}`)).toEqual(['OBSOLETE:MOVED', 'OBSOLETE:MOVED', 'SENT:null'])
    clock += 120_000
    await dispatch()
    expect(sent).toHaveLength(1)
  })

  it('un aviso manual más reciente reemplaza al que no salió', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(async () => {
      const [{ id }] = await rowsOf(ref)
      const [row] = await query<Record<string, unknown>>(`SELECT "dedupeKey","pCodeRef","toStatusId","stageName","actorId","createdAtMs","nextAttemptAtMs","updatedAtMs" FROM ${table('order_notifications')} WHERE "id"='${id}'`)

      await models().SequelizeOrderNotificationModel.schema(sandbox.db.tenant).create({ ...row, id: 'manual', dedupeKey: 'manual:x', origin: 'MANUAL', status: 'SENT', createdAtMs: Number(row.createdAtMs) + 1 })
    })
    expect((await rowsOf(ref))[0]).toMatchObject({ status: 'SKIPPED', reason: 'REPLACED' })
  })

  it.each([
    ['el general', () => enable(false), () => enable(true)],
    ['la etapa', () => setStage(stages[1], false), () => setStage(stages[1], true)]
  ])('apagar y encender %s durante un envío fallido: ese aviso ya no se reintenta', async (_name, off, on) => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(async () => { await off(); await on() })
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason: 'SETTINGS_OFF', attempts: 1 }])
    clock += 120_000
    await dispatch()
    expect(sent).toHaveLength(0)
  })

  it('apagar durante un envío que sí salió conserva su resultado', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await dispatch({ channel: { ...channel, send: async () => { await enable(false)

 return 'OK' } } })
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SENT', reason: null }])
  })

  it('editar el mensaje durante un envío fallido no impide el reintento, que sale con el texto nuevo', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(() => setStage(stages[1], true, 'Nuevo {codigo_pedido}'))
    clock += 120_000
    await dispatch()
    expect(sent.map(item => item.message)).toEqual([`Nuevo ${ref}`])
  })

  it('un aviso pendiente no sale si el pedido se movió y volvió sin registrar otro (comercio que nunca activó los automáticos)', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await query(`DELETE FROM ${table('order_notifications')}`)
    await service().send(manual(ref, 'request-unconfigured-1'), OWNER)
    await query(`DELETE FROM ${table('order_notification_settings')}`)
    // El historial distingue movimientos por milisegundo.
    await new Promise(resolve => setTimeout(resolve, 5))
    await move(ref, stages[1], stages[2]); await move(ref, stages[2], stages[1])
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING' }])
    await dispatch()
    await enable(true)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'OBSOLETE', reason: 'MOVED' }])
    expect(sent).toHaveLength(0)
  })

  it('dos avisos del mismo pedido no se envían a la vez: el segundo espera', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    expect((await repository().claim(id, false, Date.now() + clock)).kind).toBe('SEND')
    await move(ref, stages[1], stages[2])
    const second = (await rowsOf(ref)).find(row => row.status === 'PENDING')!

    expect(await repository().claim(second.id, false, Date.now() + clock)).toEqual({ kind: 'BUSY' })
    await dispatch()
    expect(sent).toHaveLength(0)
    expect((await repository().latest([ref]))[0].nextAttemptAtMs).toBeGreaterThan(Date.now() + clock + 25_000)
  })

  // --- Envío manual ---

  it('manual: puede repetirse enseguida; la misma solicitud devuelve el mismo aviso y el que no salió se reemplaza', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const first = await service().send(manual(ref, 'request-repeat-00001'), OWNER)

    expect((await service().send(manual(ref, 'request-repeat-00001'), OWNER)).id).toBe(first.id)
    results = ['UNCONFIRMED']
    await dispatch()
    expect((await service().preview(ref)).lastNotice).toMatchObject({ id: first.id, status: 'UNCONFIRMED' })
    const second = await service().send(manual(ref, 'request-repeat-00002'), OWNER)
    const third = await service().send(manual(ref, 'request-repeat-00003'), OWNER)
    const before = sent.length

    await dispatch()
    expect(sent.length - before).toBe(1)
    expect((await rowsOf(ref)).filter(row => row.origin === 'MANUAL').map(row => [row.id, row.status, row.reason])).toEqual(expect.arrayContaining([
      [first.id, 'UNCONFIRMED', 'NO_CONFIRMATION'], [second.id, 'SKIPPED', 'REPLACED'], [third.id, 'SENT', null]
    ]))
  })

  it('manual: se rechaza con un automático en envío y se permite tras uno fallido o en otra etapa', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(async () => {
      await expect(service().send(manual(ref, 'request-sending-0001'), OWNER)).rejects.toMatchObject({ code: 'TOO_SOON' })
      expect((await service().preview(ref)).lastNotice).toMatchObject({ status: 'SENDING' })
    })
    await service().send(manual(ref, 'request-sending-0002'), OWNER)
    results = ['INVALID_PHONE']
    await dispatch()
    await service().send(manual(ref, 'request-sending-0003'), OWNER)
    await dispatch()
    await move(ref, stages[1], stages[2])
    await service().send(manual(ref, 'request-sending-0004', stages[2]), OWNER)
    expect((await rowsOf(ref)).filter(row => row.origin === 'MANUAL').map(row => row.status).sort()).toEqual(['FAILED', 'PENDING', 'SENT'])
  })

  // --- Registro del cambio y ajustes ---

  it('SAVEPOINT: si falla crear el aviso, el pedido se mueve y el pendiente anterior queda intacto, pero no sale', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const spy = jest.spyOn(models().SequelizeOrderNotificationModel, 'create').mockRejectedValueOnce(new Error('disco lleno'))

    await new Promise(resolve => setTimeout(resolve, 5))
    expect(await move(ref, stages[1], stages[2])).toMatchObject({ success: true, data: { toStatusId: stages[2], notification: null } })
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING', toStatusId: stages[1] }])
    expect((await repository().order(ref)).stageId).toBe(stages[2])
    await dispatch()
    expect(sent).toHaveLength(0)
  })

  it('SAVEPOINT: un fallo al leer el historial del tablero tampoco impide mover', async () => {
    const ref = await newOrder()
    const { partitionRouter } = require('../../partitioning/main/partition-catalog')
    const original = partitionRouter.forKey.bind(partitionRouter)
    let reads = 0
    // Solo falla la lectura de este módulo; el tablero usa la misma tabla.
    const spy = jest.spyOn(partitionRouter, 'forKey').mockImplementation((...args: unknown[]) => {
      if (args[1] === 'sale_board_history' && new Error().stack?.includes('record-stage-change') && ++reads) throw new Error('partición ilegible')

      return original(...args)
    })
    const result = await move(ref, stages[0], stages[1])

    spy.mockRestore()
    expect(reads).toBe(1)
    expect(result).toMatchObject({ success: true, data: { notification: null } })
    expect((await repository().order(ref)).stageId).toBe(stages[1])
  })

  it('con el general apagado mover no registra nada', async () => {
    const ref = await newOrder()

    await enable(false)
    await move(ref, stages[0], stages[1])
    expect(await rowsOf(ref)).toHaveLength(0)
  })

  it('apagar sin haber activado nunca no cuenta como configurar: la primera activación sigue proponiendo etapas', async () => {
    await query(`DELETE FROM ${table('order_notification_settings')}`)
    await query(`DELETE FROM ${table('order_notification_stages')}`)
    expect(await service().setEnabled(false, OWNER)).toMatchObject({ configured: false, enabled: false })
    expect((await service().setEnabled(true, OWNER)).stages.map(stage => stage.enabled)).toEqual([false, true, true, true])
  })

  it('dos ediciones simultáneas de una etapa se conservan ambas', async () => {
    await setStage(stages[1], true, 'Antes')
    const original = repository().constructor.prototype.saveStage
    // Las dos leen antes de que cualquiera escriba.
    let waiting: Array<() => void> = []
    const spy = jest.spyOn(repository().constructor.prototype, 'saveStage').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      await new Promise<void>(resolve => { waiting.push(resolve); if (waiting.length === 2) { for (const go of waiting) go(); waiting = [] } })

      return original.apply(this, args)
    })

    await Promise.all([service().updateStage({ statusId: stages[1], template: 'Después' }, OWNER), service().updateStage({ statusId: stages[1], enabled: false }, OWNER)])
    spy.mockRestore()
    expect((await service().settings()).stages[1]).toMatchObject({ enabled: false, template: 'Después' })
  })

  it('una etapa creada con los avisos apagados no se enciende al reactivarlos, y eliminarla de verdad la silencia', async () => {
    const { OrderWorkflowFactory } = require('../../order_workflow/main/factories/order-workflow.factory')
    const statuses = OrderWorkflowFactory(STORE).statusesAdmin

    await enable(false)
    const { idStatus } = await statuses.create({ name: 'EN CAMINO' })

    await enable(true)
    const stage = async () => (await service().settings()).stages.find(item => item.statusId === idStatus)

    expect(await stage()).toMatchObject({ enabled: false })
    await service().updateStage({ statusId: idStatus, enabled: true, template: 'Va en camino' }, OWNER)
    expect(await stage()).toMatchObject({ enabled: true })
    await statuses.remove(idStatus)
    expect((await repository().settings()).stages.find((item: { statusId: string }) => item.statusId === idStatus)).toMatchObject({ enabled: false, template: 'Va en camino' })
  })

  // --- Datos ---

  it('pedido rechazado: no se avisa', async () => {
    const ref = await newOrder()
    const [{ idStatus }] = await query<{ idStatus: string }>(`SELECT "idStatus" FROM ${table('order_status_types')} WHERE "state"=5`)

    await move(ref, stages[0], stages[1])
    await query(`UPDATE ${table('sale_index')} SET "idStatus"='${idStatus}' WHERE "pCodeRef"='${ref}'`)
    await dispatch()
    expect(await rowsOf(ref)).toMatchObject([{ status: 'OBSOLETE', reason: 'ORDER_CLOSED' }])
  })

  it('una transición no puede tener dos avisos', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await expect(query(`INSERT INTO ${table('order_notifications')} ("id","dedupeKey","pCodeRef","toStatusId","stageName","actorId","origin","status","attempts","createdAtMs","nextAttemptAtMs","updatedAtMs")
      SELECT 'otro',"dedupeKey","pCodeRef","toStatusId","stageName","actorId","origin","status","attempts","createdAtMs","nextAttemptAtMs","updatedAtMs" FROM ${table('order_notifications')} WHERE "pCodeRef"='${ref}'`)).rejects.toThrow()
    expect(await rowsOf(ref)).toHaveLength(1)
  })

  it('la limpieza borra lo antiguo ya terminado, nunca lo pendiente ni lo que está en envío', async () => {
    const statuses = ['PENDING', 'SENDING', 'SENT', 'UNCONFIRMED', 'FAILED', 'SKIPPED', 'OBSOLETE']

    await models().SequelizeOrderNotificationModel.schema(sandbox.db.tenant).bulkCreate([...statuses, 'RECENT'].map(status => ({
      id: status, dedupeKey: status, pCodeRef: 'purge', toStatusId: 's', stageName: 's', actorId: OWNER, origin: 'AUTO', status: status === 'RECENT' ? 'SENT' : status,
      createdAtMs: status === 'RECENT' ? 2000 : 1000, nextAttemptAtMs: 1000, updatedAtMs: 1000
    })))
    await repository().purge(2000)
    expect((await rowsOf('purge')).map(row => row.id).sort()).toEqual(['PENDING', 'RECENT', 'SENDING'])
  })

  it('revertir una baja conserva quién la cambió', async () => {
    const client = await newClient()
    const ref = await newOrder(client)
    const optOut = () => query<{ optedOut: unknown, updatedBy: string }>(`SELECT "optedOut","updatedBy" FROM ${table('order_notification_optouts')} WHERE "clientId"='${client}'`)

    await service().setOptOut(ref, true, OWNER)
    expect((await service().preview(ref)).optedOut).toBe(true)
    await service().setOptOut(ref, false, 'otro-usuario')
    const [row] = await optOut()

    expect(Boolean(row.optedOut)).toBe(false)
    expect(row.updatedBy).toBe('otro-usuario')
    expect((await service().preview(ref)).optedOut).toBe(false)
  })

  it('la migración de bajas agrega la columna a una tabla anterior, conserva las filas como baja y es repetible', async () => {
    const migration = require('../infrastructure/db/sequelize/migrations/ddl/20261224220000-order-notification-optout-history')
    const qi = sandbox.db.connect().getQueryInterface()
    const at = { tableName: 'order_notification_optouts', schema: sandbox.db.tenant }

    await query(`DELETE FROM ${table('order_notification_optouts')}`)
    await migration.down(qi, sandbox.db.tenant)
    expect(await qi.describeTable(at)).not.toHaveProperty('optedOut')
    await query(`INSERT INTO ${table('order_notification_optouts')} ("clientId","updatedBy","updatedAtMs") VALUES ('${clientId}','${OWNER}',1)`)
    await migration.up(qi, sandbox.db.tenant)
    await migration.up(qi, sandbox.db.tenant)
    expect((await service().preview(await newOrder())).optedOut).toBe(true)
    await query(`DELETE FROM ${table('order_notification_optouts')}`)
  })

  it('dos comercios migrados no comparten ajustes, avisos ni bajas', async () => {
    const other = '7d2c6e3a-9f54-4ba8-8c33-4e5f6a7b8c9d'
    const { SequelizeOrderNotificationsRepository } = require('../infrastructure/repositories/sequelize-order-notifications.repository')
    const { getTenantName } = require('../../../shared/utils/tenant.utils')

    await sandbox.db.models.User.schema('public').create({ id: other, email: 'otra@test.local', name: 'Otra' } as never)
    await sandbox.db.models.Store.schema('public').create({ idStore: other, id: other, storeName: 'Otra tienda', deliveryTimeMinutes: 30, emailStore: 'otra@test.local', storePhone: '3000000001' } as never)
    await (await sandbox.db.umzug.createUmzugMigrator(getTenantName(other))).up()
    const second = new SequelizeOrderNotificationsRepository(other)
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    const [{ id }] = await rowsOf(ref)

    expect(await second.settings()).toEqual({ configured: false, enabled: false, stages: [] })
    expect(await second.latest([ref])).toEqual([])
    expect(await second.history(ref, 10)).toEqual([])
    expect(await second.order(ref)).toBeNull()
    expect(await second.cancel(id, Date.now())).toBeNull()
    expect(await second.claim(id, false, Date.now() + clock)).toEqual({ kind: 'BUSY' })
    await second.setEnabled(true, OWNER, () => [])
    await second.setEnabled(false, OWNER, () => [])
    expect((await repository().settings()).enabled).toBe(true)
    expect(await rowsOf(ref)).toMatchObject([{ status: 'PENDING' }])
  })

  it('el cliente genérico se reconoce por su id aunque no tenga la marca', async () => {
    const clients = sandbox.db.models.Client.schema(sandbox.db.tenant)

    await clients.update({ default: null } as never, { where: { cliId: STORE } as never })
    await clients.update({ clientNumber: '3001234567' } as never, { where: { cliId: STORE } as never })
    const ref = await newOrder(STORE)

    await move(ref, stages[0], stages[1])
    expect(await rowsOf(ref)).toMatchObject([{ status: 'SKIPPED', reason: 'NO_CLIENT' }])
  })

  it('manual: tras un automático de la misma etapa se advierte en la vista previa y puede enviarse', async () => {
    for (const result of ['OK', 'UNCONFIRMED'] as const) {
      const ref = await newOrder()

      await move(ref, stages[0], stages[1])
      results = [result]
      await dispatch()
      expect((await service().preview(ref)).lastNotice).toMatchObject({ origin: 'AUTO', status: result === 'OK' ? 'SENT' : 'UNCONFIRMED' })
      expect(await service().send(manual(ref, `request-auto-${ref}-01`), OWNER)).toMatchObject({ status: 'PENDING' })
      await dispatch()
    }
  })

  it.each(['OK', 'UNCONFIRMED'] as const)('manual: si el automático salió (%s) con la vista previa abierta, no se repite sin confirmarlo', async result => {
    const ref = await newOrder()
    const send = (requestId: string, seen: { seenNoticeId?: string | null } = {}) => api().Mutation.sendOrderNotification(null, { ...manual(ref, requestId), ...seen }, context)
    const id = `request-seen-${ref}-01`

    await move(ref, stages[0], stages[1])
    expect((await service().preview(ref)).lastNotice).toBeNull()
    results = [result]
    await dispatch()
    expect(await send(id, { seenNoticeId: null })).toMatchObject({ success: false, code: 'ALREADY_NOTIFIED', notification: null })
    expect(await send(id, { seenNoticeId: 'otro' })).toMatchObject({ success: false, code: 'ALREADY_NOTIFIED' })
    expect(await rowsOf(ref)).toHaveLength(1)
    const { lastNotice } = await service().preview(ref)
    const confirmed = await send(id, { seenNoticeId: lastNotice.id })

    expect(confirmed).toMatchObject({ success: true, notification: { status: 'PENDING' } })
    await dispatch()
    // La misma solicitud sigue siendo el mismo aviso, aunque ya haya otro más reciente que el visto.
    expect((await send(id, { seenNoticeId: null })).notification.id).toBe(confirmed.notification.id)
    // Un cliente anterior no informa lo que vio: se envía como siempre.
    expect(await send(`request-seen-${ref}-02`)).toMatchObject({ success: true })
  })

  it('manual: lo que salió en otra etapa no exige confirmar, y un aviso antiguo se ve aunque después haya muchos descartados', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await dispatch()
    const [{ id }] = await rowsOf(ref)

    for (let turn = 0; turn < 11; turn++) { await move(ref, stages[1], stages[2]); await move(ref, stages[2], stages[1]) }
    expect((await service().preview(ref)).lastNotice).toMatchObject({ id })
    await move(ref, stages[1], stages[2])
    expect(await service().send({ ...manual(ref, 'request-stage-000001', stages[2]), seenNoticeId: null }, OWNER)).toMatchObject({ status: 'PENDING' })
  })

  it('manual: con otro aviso saliendo explica que hay que esperar a que termine', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(() => expect(service().send(manual(ref, 'request-inflight-001'), OWNER)).rejects.toMatchObject({ code: 'TOO_SOON', message: expect.stringContaining('Hay otro aviso') }))
  })

  /** Deja lo ya escrito `ms` adelante, como si después se corrigiera la hora del equipo. */
  const intoTheFuture = async (ms: number): Promise<void> => {
    for (const { name } of await query<{ name: string }>(`SELECT "name" FROM sqlite_master WHERE type='table' AND "name" LIKE '${sandbox.db.tenant}.sale_board_history%'`)) {
      await query(`UPDATE "${name}" SET "atMs" = "atMs" + ${ms}`)
    }
    await query(`UPDATE ${table('order_notifications')} SET "createdAtMs" = "createdAtMs" + ${ms}`)
  }

  it('si el reloj del equipo se atrasa, el aviso del último movimiento sale igual', async () => {
    const [auto, byHand] = [await newOrder(), await newOrder()]
    const HOUR = 3_600_000

    await move(auto, stages[0], stages[1]); await move(byHand, stages[0], stages[1])
    await service().send(manual(auto, 'request-clock-000002'), OWNER)
    // Lo escrito antes de corregir la hora queda en el futuro.
    await intoTheFuture(HOUR)
    await move(auto, stages[1], stages[2])
    await query(`DELETE FROM ${table('order_notifications')} WHERE "pCodeRef"='${byHand}'`)
    await service().send(manual(byHand, 'request-clock-000001'), OWNER)
    await dispatch()
    expect(sent).toHaveLength(2)
    expect((await rowsOf(auto)).map(row => row.status).sort()).toEqual(['OBSOLETE', 'SENT', 'SKIPPED'])
  })

  it('si el reloj se atrasa durante un envío fallido, los movimientos posteriores lo dejan atrás igual', async () => {
    const ref = await newOrder()

    await move(ref, stages[0], stages[1])
    await rejectWhile(async () => {
      await intoTheFuture(60_000)
      await move(ref, stages[1], stages[2]); await move(ref, stages[2], stages[1])
    })
    clock += 120_000
    await dispatch()
    expect(sent).toHaveLength(1)
  })
})
