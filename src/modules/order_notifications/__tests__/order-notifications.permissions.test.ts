/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

import { applyAuthorization } from '../../../shared/infrastructure/authorization/authorize'
import { registerFeatureAccessChecker } from '../../../shared/infrastructure/authorization/feature-gates'
import type { PermissionMap } from '../../../shared/infrastructure/authorization/permission-catalog'

const STORE = '5b0a4c1e-7d32-4f86-9a11-2c3d4e5f6a7b'
const roles = new Map<string, PermissionMap>()
const socketPolicies: unknown[] = []

jest.mock('../../../shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('../../../shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_context: unknown, userId: string, idStore: string) => ({ idStore, userId, eId: null, role: null, isOwner: false, permissions: roles.get(userId) ?? {} }))
}))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({
  ...jest.requireActual('@modules/cash_management/infrastructure/validators/cash-access'),
  authorizeCashSubscriber: jest.fn(async (_params: unknown, _store: string, policy: unknown) => { socketPolicies.push(policy); throw new Error('denied') })
}))
const settings = { enabled: true, stages: [] }
const notice = { id: 'n', pCodeRef: 'p', toStatusId: 's', stageName: 'LISTO', status: 'SENT', createdAtMs: 0, nextAttemptAtMs: 0, processedAtMs: 0 }

jest.mock('../main/factories/order-notifications.factory', () => ({
  OrderNotificationsFactory: () => ({
    settings: async () => settings, channelState: async () => 'CONNECTED', latest: async () => [], history: async () => [], preview: async () => ({ lastNotice: null }),
    setEnabled: async () => settings, updateStage: async () => settings, send: async () => notice, sendNow: async () => notice, cancel: async () => notice, setOptOut: async () => undefined
  })
}))

import { orderNotificationsResolvers } from '../interfaces/graphql/resolvers/order-notifications.resolver'
import { orderNotificationsChanged } from '../interfaces/graphql/subscriptions/order-notifications-changed.subscription'

/** Regla de negocio esperada, no la tabla de políticas: cada operación con lo mínimo que la permite y lo que no basta. */
const MATRIX: Array<['Query' | 'Mutation', string, PermissionMap, PermissionMap[]]> = [
  ['Mutation', 'setOrderNotificationsEnabled', { settings: ['update'], whatsapp: ['update'] }, [{ settings: ['update'] }, { whatsapp: ['update'] }, { orders: ['read', 'update'], whatsapp: ['read'] }]],
  ['Mutation', 'updateOrderNotificationStage', { settings: ['update'], whatsapp: ['update'] }, [{ settings: ['update'] }, { whatsapp: ['update'] }]],
  ['Mutation', 'sendOrderNotification', { orders: ['update'], whatsapp: ['read'] }, [{ orders: ['update'] }, { whatsapp: ['read'] }, { orders: ['read'], whatsapp: ['read'] }]],
  ['Mutation', 'sendOrderNotificationNow', { orders: ['update'] }, [{ orders: ['read'] }, { whatsapp: ['read'] }]],
  ['Mutation', 'cancelOrderNotification', { orders: ['update'] }, [{ orders: ['read'] }]],
  ['Mutation', 'setOrderNotificationOptOut', { orders: ['update'] }, [{ orders: ['read'] }]],
  ['Query', 'orderNotificationSettings', { orders: ['read'] }, [{ products: ['read'] }]],
  ['Query', 'orderNotificationSettings', { settings: ['read'] }, [{}]],
  ['Query', 'orderNotificationChannel', { orders: ['read'] }, [{ products: ['read'] }]],
  ['Query', 'orderNotificationStatuses', { orders: ['read'] }, [{ settings: ['read'] }]],
  ['Query', 'orderNotificationHistory', { orders: ['read'] }, [{ settings: ['read'] }]],
  ['Query', 'orderNotificationPreview', { orders: ['read'] }, [{ settings: ['read'] }]]
]

describe('permisos de los avisos de seguimiento', () => {
  const wrapped = applyAuthorization({ Query: orderNotificationsResolvers.Query, Mutation: orderNotificationsResolvers.Mutation }) as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>>>
  let users = 0
  const run = async (root: string, operation: string, permissions: PermissionMap): Promise<string> => {
    const id = `u${++users}`

    roles.set(id, permissions)
    const context = { User: { id, restaurant: { idStore: STORE } }, restaurant: STORE } as unknown as GraphQLContext

    try { await wrapped[root][operation](null, { pCodeRefs: [] }, context, {}) } catch (error) { return String((error as { extensions?: { code?: string } }).extensions?.code ?? error) }

    return 'ALLOWED'
  }

  afterEach(() => { registerFeatureAccessChecker(null) })

  it.each(MATRIX)('%s.%s', async (root, operation, enough, insufficient) => {
    expect(await run(root, operation, enough)).toBe('ALLOWED')
    for (const permissions of insufficient) expect(await run(root, operation, permissions)).toBe('FORBIDDEN')
  })

  it('todas las operaciones del módulo están en la matriz', () => {
    expect([...new Set(MATRIX.map(([, operation]) => operation))].sort())
      .toEqual([...Object.keys(orderNotificationsResolvers.Query), ...Object.keys(orderNotificationsResolvers.Mutation)].sort())
  })

  it.each([['sendOrderNotification'], ['sendOrderNotificationNow']])('%s exige además que el plan incluya WhatsApp', async operation => {
    registerFeatureAccessChecker(async (_store, feature) => feature === 'whatsapp.access' ? { allowed: false, code: 'FEATURE_LOCKED', message: 'no' } as never : { allowed: true } as never)
    expect(await run('Mutation', operation, { orders: ['update'], whatsapp: ['read'] })).toBe('FEATURE_LOCKED')
  })

  it('la suscripción se autoriza con la política de lectura de pedidos', async () => {
    await expect(orderNotificationsChanged.subscribe(null, { storeId: STORE }, { pubsub: {} as never })).rejects.toThrow('denied')
    expect(socketPolicies).toEqual([expect.objectContaining({ anyOf: [['orders', 'read']] })])
  })
})
