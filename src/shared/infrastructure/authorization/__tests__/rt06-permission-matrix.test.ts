/** @jest-environment node */
/**
 * RT-06 (red team, agente 06): matriz rol × operación ejecutando la política REAL del backend
 * (applyAuthorization → enforcePolicy) sobre el mapa central de resolvers, sin pasar por el front.
 * El oráculo es la regla de negocio esperada (columna `expected`), no la tabla de políticas.
 */
import { parse, subscribe } from 'graphql'
import { PubSub } from 'graphql-subscriptions'

import { canAccessReport } from '../../../../modules/reports/domain/catalog/report-catalog'
import { applyAuthorization } from '../authorize'
import { fullPermissions, type PermissionMap } from '../permission-catalog'

const STORE = 'rt06-store-a'
/**
 * Socket guard: token = user id; rejects without token, with another tenant, or a revoked user.
 * The real authorizeCashSubscriber (JWT + session version + membership) is covered by cash-access tests;
 * here we assert the subscriptions call it with the socket tenant and the right policy, per event.
 */
const revoked = new Set<string>()
const socketCalls: Array<{ store: string; policy: unknown }> = []

jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => {
  const authorizeCashSubscriber = jest.fn(async (params: { authorization?: string; restaurant?: string } | undefined, store: string, policy: unknown) => {
    socketCalls.push({ store, policy })
    const user = params?.authorization

    if (!user || params?.restaurant !== store || revoked.has(user)) {
      throw Object.assign(new Error('denied'), { extensions: { code: 'FORBIDDEN' } })
    }

    return user
  })

  return {
    authorizeCashSubscriber,
    // Como el real: al suscribirse exige token; por evento, la membresía y el permiso aunque el token haya vencido.
    authorizeSubscription: async (params: { authorization?: string; restaurant?: string } | undefined, store: string, policy: never) => {
      const userId = await authorizeCashSubscriber(params, store, policy)
      const { enforcePolicy } = require('../authorize')

      return { userId, recheck: async () => await enforcePolicy(policy, { User: { id: userId }, restaurant: store }) }
    }
  }
})
const memberships = new Map<string, { isOwner: boolean; permissions: PermissionMap }>()

jest.mock('../access-resolver', () => {
  const actual = jest.requireActual('../access-resolver')

  return {
    ...actual,
    getMembership: jest.fn(async (_ctx: unknown, userId: string, idStore: string) => {
      const m = memberships.get(`${userId}@${idStore}`)

      return m ? { idStore, userId, eId: null, role: { idRole: null, name: userId }, ...m } : null
    })
  }
})

const ROLES: Record<string, { isOwner: boolean; permissions: PermissionMap }> = {
  owner: { isOwner: true, permissions: fullPermissions() },
  admin: { isOwner: false, permissions: fullPermissions() },
  cashier: { isOwner: false, permissions: { orders: ['read', 'create', 'update'], finance: ['create'], products: ['read'], tables: ['read', 'create', 'update'] } },
  limited: { isOwner: false, permissions: { orders: ['read', 'create'] } },
  noFinance: { isOwner: false, permissions: { orders: ['read', 'create', 'update', 'cancel'], products: ['read', 'create', 'update'], categories: ['read', 'update'], inventory: ['read'], settings: ['read'], reports: ['read', 'export'] } }
}

for (const [name, m] of Object.entries(ROLES)) memberships.set(`${name}@${STORE}`, m)
// Usuario de exportes (jobs propios) para reportJobUpdated.
memberships.set(`u-me@${STORE}`, { isOwner: false, permissions: { reports: ['read', 'export'] } })

// Resolver sentinela: si la política deja pasar, devuelve 'ALLOWED'.
const SENTINEL = async () => 'ALLOWED'
const QUERIES = ['profitAndLoss', 'taxReport', 'taxProfileImpact', 'stockReconciliation', 'getCashMovements', 'trialBalance', 'getPreviousCashFloat']
const MUTATIONS = ['updateStoreLegalProfile', 'cancelScheduledTaxProfileVersion', 'updateAccountingMapping', 'reclassifyUnclassifiedCharges',
  'requestReportExport', 'downloadReport', 'cancelUnpaidSaleOrder', 'requestFullSaleCancellation', 'recordCashMovement', 'reverseCashMovement',
  'editOneCategoryProduct', 'editProductFoods', 'updateProductCategory', 'registerSalesStore', 'beginCashClose', 'submitCashCount', 'finalizeCashClose', 'approveCashClose']
const wrapped = applyAuthorization({
  Query: Object.fromEntries(QUERIES.map(q => [q, SENTINEL])),
  Mutation: Object.fromEntries(MUTATIONS.map(m => [m, SENTINEL]))
}) as { Query: Record<string, Function>; Mutation: Record<string, Function> }
const run = async (role: string, root: 'Query' | 'Mutation', op: string, store = STORE): Promise<string> => {
  try {
    return await wrapped[root][op](null, {}, { User: { id: role }, restaurant: store }, {})
  } catch (e) {
    return String((e as { extensions?: { code?: string } }).extensions?.code ?? (e as Error).message)
  }
}
// Esperado = regla de negocio declarada en la tarea / docs (no la tabla de políticas).
const A = 'ALLOWED', F = 'FORBIDDEN'
const EXPECTED: Record<string, Record<string, string>> = {
  'Mutation.updateStoreLegalProfile': { owner: A, admin: F, cashier: F, limited: F, noFinance: F },
  'Mutation.cancelScheduledTaxProfileVersion': { owner: A, admin: F, cashier: F, limited: F, noFinance: F },
  'Mutation.updateAccountingMapping': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Mutation.reclassifyUnclassifiedCharges': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Query.profitAndLoss': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Query.taxReport': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Query.trialBalance': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Query.getCashMovements': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Mutation.recordCashMovement': { owner: A, admin: A, cashier: A, limited: F, noFinance: F },
  'Query.getPreviousCashFloat': { owner: A, admin: A, cashier: A, limited: A, noFinance: A },
  'Mutation.beginCashClose': { owner: A, admin: A, cashier: A, limited: F, noFinance: F },
  'Mutation.submitCashCount': { owner: A, admin: A, cashier: A, limited: F, noFinance: F },
  'Mutation.finalizeCashClose': { owner: A, admin: A, cashier: A, limited: F, noFinance: F },
  'Mutation.approveCashClose': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Mutation.reverseCashMovement': { owner: A, admin: A, cashier: F, limited: F, noFinance: F },
  'Mutation.cancelUnpaidSaleOrder': { owner: A, admin: A, cashier: F, limited: F, noFinance: A },
  'Mutation.registerSalesStore': { owner: A, admin: A, cashier: A, limited: A, noFinance: A }
}

describe('RT-06 matriz de permisos (backend real)', () => {
  const matrix: Record<string, Record<string, string>> = {}

  beforeAll(async () => {
    for (const [root, ops] of [['Query', QUERIES], ['Mutation', MUTATIONS]] as const) {
      for (const op of ops) {
        matrix[`${root}.${op}`] = {}
        for (const role of Object.keys(ROLES)) matrix[`${root}.${op}`][role] = await run(role, root, op)
      }
    }
    // Volcado para el informe.
    // eslint-disable-next-line no-console
    console.log('RT06_MATRIX ' + JSON.stringify(matrix))
  })

  it.each(Object.keys(EXPECTED))('%s cumple la regla de negocio por rol', (key) => {
    expect(matrix[key]).toEqual(EXPECTED[key])
  })

  it('otro tenant: un owner de A no opera en B (TENANT_ACCESS_DENIED)', async () => {
    expect(await run('owner', 'Query', 'profitAndLoss', 'rt06-store-b')).toBe('TENANT_ACCESS_DENIED')
    expect(await run('owner', 'Mutation', 'registerSalesStore', 'rt06-store-b')).toBe('TENANT_ACCESS_DENIED')
  })

  it('sin sesión: UNAUTHENTICATED', async () => {
    await expect(wrapped.Query.taxReport(null, {}, { restaurant: STORE }, {})).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } })
  })

  it('exportes financial.* solo con finance.read', () => {
    for (const id of ['financial.taxes', 'financial.taxesDetail', 'financial.profit']) {
      const byRole = Object.fromEntries(Object.entries(ROLES).map(([r, m]) => [r, canAccessReport(m.permissions, id)]))

      expect(byRole).toEqual({ owner: true, admin: true, cashier: false, limited: false, noFinance: false })
    }
  })

  /**
   * RT-06-S: el resolver de un rol "sin permisos financieros" puede cambiar la categoría de un producto
   * (products.update) — y con ello su impuesto efectivo heredado de la categoría — sin settings.update.
   */
  it('RT-06-03: la política de updateProductCategory es products.update; el guard fiscal vive en el resolver (product-category-tax-authorization.test.ts)', async () => {
    expect(await run('noFinance', 'Mutation', 'updateProductCategory')).toBe('ALLOWED')
  })
})

describe('RT-06-01 suscripciones WS (wsSchema real)', () => {
  const { QUERY_POLICIES } = require('../operation-policies')
  const VICTIM = 'victim-store'
  const open = async (doc: string, connectionParams?: Record<string, unknown>) => {
    const pubsub = new PubSub()
    const { wsSchema } = require('../../../../ws-schema')
    let it: unknown

    try {
      it = await subscribe({ schema: wsSchema, document: parse(doc), contextValue: { pubsub, connectionParams } })
    } catch (e) {
      return { rejected: true as const, error: e }
    }
    if (!it || !(Symbol.asyncIterator in (it as object))) return { rejected: true as const, error: it }
    const iterator = it as AsyncIterableIterator<{ data?: Record<string, unknown> }>
    // Publishes each payload and collects what reaches the subscriber.
    const deliver = async (topic: string, payloads: Array<Record<string, unknown>>): Promise<unknown[]> => {
      const got: unknown[] = []
      const pump = (async () => { for (;;) { const r = await iterator.next()

 if (r.done) return; got.push(Object.values(r.value.data ?? {})[0]) } })()

      void pump.catch(() => undefined)
      await new Promise(r => setTimeout(r, 10))
      for (const p of payloads) { await pubsub.publish(topic, { [topic]: p }); await new Promise(r => setTimeout(r, 15)) }
      await iterator.return?.()

      return got
    }

    return { rejected: false as const, deliver }
  }
  const ownerOf = (store: string, user = 'owner') => ({ authorization: user, restaurant: store })

  beforeEach(() => { revoked.clear(); socketCalls.length = 0 })

  it.each([
    ['StockUpdatedAll', `subscription { StockUpdatedAll(idStore: "${VICTIM}") { pId } }`],
    ['StockUpdatedById', 'subscription { StockUpdatedById(pId: "p-secret") { pId } }'],
    ['reportJobUpdated', 'subscription { reportJobUpdated(jobId: "job-1") { jobId } }'],
    ['newStoreOrder', `subscription { newStoreOrder(idStore: "${VICTIM}") { id } }`]
  ])('%s: socket SIN token se rechaza', async (_name, doc) => {
    expect((await open(doc)).rejected).toBe(true)
  })

  it('StockUpdatedAll: miembro de A que pide el idStore de B se rechaza', async () => {
    expect((await open(`subscription { StockUpdatedAll(idStore: "${VICTIM}") { pId } }`, ownerOf(STORE))).rejected).toBe(true)
  })

  it('StockUpdatedAll: solo eventos de su tienda, política de inventario, y se corta al revocar', async () => {
    const s = await open(`subscription { StockUpdatedAll(idStore: "${STORE}") { pId newStock } }`, ownerOf(STORE))

    if (s.rejected) throw s.error
    expect(socketCalls[0]).toEqual({ store: STORE, policy: QUERY_POLICIES.inventoryAvailability })
    const got = await s.deliver('StockUpdatedAll', [
      { pId: 'mine', newStock: 1, idStore: STORE },
      { pId: 'other', newStock: 2, idStore: VICTIM }
    ])

    expect(got).toEqual([{ pId: 'mine', newStock: 1 }])
  })

  it('token vencido tras suscribirse (membresía vigente): los eventos siguen llegando', async () => {
    const s = await open(`subscription { StockUpdatedAll(idStore: "${STORE}") { pId } }`, ownerOf(STORE, 'cashier'))

    if (s.rejected) throw s.error
    revoked.add('cashier') // el JWT del socket ya no verifica (TTL 15 min)
    expect(await s.deliver('StockUpdatedAll', [{ pId: 'after-expiry', idStore: STORE }])).toEqual([{ pId: 'after-expiry' }])
  })

  it('miembro revocado (membresía retirada) deja de recibir', async () => {
    const s = await open(`subscription { StockUpdatedAll(idStore: "${STORE}") { pId } }`, ownerOf(STORE, 'limited'))

    if (s.rejected) throw s.error
    const saved = memberships.get(`limited@${STORE}`)!

    memberships.delete(`limited@${STORE}`)
    try {
      expect(await s.deliver('StockUpdatedAll', [{ pId: 'after-revoke', idStore: STORE }])).toEqual([])
    } finally {
      memberships.set(`limited@${STORE}`, saved)
    }
  })

  it('newStoreOrder: solo pedidos de su tienda; sigue tras vencer el token y termina al perder el acceso', async () => {
    const s = await open(`subscription { newStoreOrder(idStore: "${STORE}") { id } }`, ownerOf(STORE, 'limited'))

    if (s.rejected) throw s.error
    revoked.add('limited') // el JWT del socket ya no verifica (TTL 15 min)
    expect(await s.deliver('newStoreOrder', [{ id: 'mio', idStore: STORE }, { id: 'ajeno', idStore: VICTIM }, { id: 'otro-mio', idStore: STORE }])).toEqual([{ id: 'mio' }, { id: 'otro-mio' }])
    revoked.clear()

    const fired = await open(`subscription { newStoreOrder(idStore: "${STORE}") { id } }`, ownerOf(STORE, 'limited'))

    if (fired.rejected) throw fired.error
    const saved = memberships.get(`limited@${STORE}`)!

    memberships.delete(`limited@${STORE}`)
    try {
      expect(await fired.deliver('newStoreOrder', [{ id: 'tras-despido', idStore: STORE }])).toEqual([])
      memberships.set(`limited@${STORE}`, saved)
      // Terminada: recuperar el acceso exige suscribirse de nuevo.
      expect(await fired.deliver('newStoreOrder', [{ id: 'reactivado', idStore: STORE }])).toEqual([])
    } finally {
      memberships.set(`limited@${STORE}`, saved)
    }
  })

  it('el esquema ya no ofrece las suscripciones de ejemplo sin sesión', () => {
    const { wsSchema } = require('../../../../ws-schema')

    expect(Object.keys(wsSchema.getSubscriptionType().getFields())).not.toContain('greetings')
    expect(wsSchema.getSubscriptionType().getFields()).not.toHaveProperty('increment')
  })

  it('fallo de infraestructura al verificar el acceso: descarta el evento y lo registra (LogWarning)', async () => {
    const logger = require('@shared/utils/logger.utils')
    const warn = jest.spyOn(logger, 'LogWarning').mockImplementation(() => undefined)
    const s = await open(`subscription { StockUpdatedAll(idStore: "${STORE}") { pId } }`, ownerOf(STORE, 'admin'))

    if (s.rejected) throw s.error
    require('../access-resolver').getMembership.mockRejectedValueOnce(new Error('db down'))
    expect(await s.deliver('StockUpdatedAll', [{ pId: 'x', idStore: STORE }])).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down'))
    warn.mockRestore()
  })

  it('StockUpdatedById: filtra por el tenant del socket (incluida la alerta de umbral)', async () => {
    const s = await open('subscription { StockUpdatedById(pId: "p1") { pId event } }', ownerOf(STORE))

    if (s.rejected) throw s.error
    const got = await s.deliver('StockUpdatedById', [
      { pId: 'p1', idStore: VICTIM },
      { pId: 'p1', idStore: STORE, event: 'THRESHOLD_ALERT' }
    ])

    expect(got).toEqual([{ pId: 'p1', event: 'THRESHOLD_ALERT' }])
  })

  it('reportJobUpdated: solo jobs propios del tenant, política reports.export', async () => {
    const s = await open('subscription { reportJobUpdated(jobId: "job-1") { jobId idUser } }', ownerOf(STORE, 'u-me'))

    if (s.rejected) throw s.error
    expect(socketCalls[0]).toEqual({ store: STORE, policy: QUERY_POLICIES.downloadReport })
    const got = await s.deliver('reportJobUpdated', [
      { jobId: 'job-1', idUser: 'u-victim', idStore: STORE },
      { jobId: 'job-1', idUser: 'u-me', idStore: VICTIM },
      { jobId: 'job-1', idUser: 'u-me', idStore: STORE }
    ])

    expect(got).toEqual([{ jobId: 'job-1', idUser: 'u-me' }])
  })
})
