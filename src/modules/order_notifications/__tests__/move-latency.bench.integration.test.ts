/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-notify-bench'
const OWNER = 'owner-notify-bench'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(300_000)
const run = process.env.NOTIFY_BENCH ? describe : describe.skip

/** Latencia de moveOrderBoardStatus (NOTIFY_BENCH=off|on). Se omite sin la variable. */
run('latencia del cambio de etapa', () => {
  afterAll(() => sandbox.teardown())
  it('mide', async () => {
    await sandbox.setup()
    const { orderResolvers } = require('../../status_order/interfaces/graphql/resolvers/order.resolver')
    const { seedSale } = require('../../status_order/__tests__/support/seed-sale')
    const context = { restaurant: STORE, User: { id: OWNER, restaurant: { idStore: STORE } }, access: { idStore: STORE, userId: OWNER, isOwner: true, eId: null, role: null, permissions: require('../../../shared/infrastructure/authorization/permission-catalog').fullPermissions() } }
    const statuses = (await sandbox.db.connect().query(`SELECT "idStatus","state" FROM "${sandbox.db.tenant}.order_status_types" WHERE "active"=1 ORDER BY "priority"`))[0] as Array<{ idStatus: string, state: number }>
    const [a, b] = statuses.filter(s => ![4, 5].includes(Number(s.state))).map(s => s.idStatus)
    let clientId: string | null = null

    if (process.env.NOTIFY_BENCH === 'on') {
      const client = await sandbox.db.models.Client.schema(sandbox.db.tenant).create({ idStore: STORE, clientName: 'Ana', clientNumber: '3001234567', clState: 1, gender: 1, email: null, default: false } as never)

      clientId = (client as unknown as { get: (k: string) => string }).get('cliId')
      const { orderNotificationsResolvers } = require('../interfaces/graphql/resolvers/order-notifications.resolver')

      await orderNotificationsResolvers.Mutation.setOrderNotificationsEnabled(null, { enabled: true }, context)
      for (const statusId of [a, b]) await orderNotificationsResolvers.Mutation.updateOrderNotificationStage(null, { statusId, enabled: true }, context)
    }
    const N = 60

    for (let i = 0; i < N; i++) await seedSale(STORE, { pCodeRef: `BN-${i}`, idStatus: a, clientId, totalProductsPrice: 1000, netTotal: 1000 })
    const times: number[] = []

    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < N; i++) {
        const [from, to] = round % 2 ? [b, a] : [a, b]
        const at = performance.now()
        const result = await orderResolvers.Mutation.moveOrderBoardStatus(null, { input: { pCodeRef: `BN-${i}`, expectedStatusId: from, toStatusId: to } }, context)

        if (round > 0) times.push(performance.now() - at)
        expect(result.success).toBe(true)
      }
    }
    times.sort((x, y) => x - y)
    const p = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))].toFixed(2)

    process.stdout.write(`BENCH ${process.env.NOTIFY_BENCH} n=${times.length} p50=${p(0.5)} p95=${p(0.95)} p99=${p(0.99)} ms\n`)
  })
})
