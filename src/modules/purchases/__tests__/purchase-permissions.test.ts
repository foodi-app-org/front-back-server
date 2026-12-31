/** @jest-environment node */
/**
 * Permiso de cada operación de compras y proveedores ejecutando la política REAL (applyAuthorization), como en
 * RT-06. El oráculo es la regla de negocio de cada fila, no la tabla de políticas.
 */
import { applyAuthorization } from '@shared/infrastructure/authorization/authorize'
import { fullPermissions, type PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

const STORE = 'perm-store-a'
const mockMemberships = new Map<string, { isOwner: boolean, permissions: PermissionMap }>()

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_ctx: unknown, userId: string, idStore: string) => {
    const membership = mockMemberships.get(`${userId}@${idStore}`)

    return membership ? { idStore, userId, eId: null, role: { idRole: null, name: userId }, ...membership } : null
  })
}))

/** Un permiso por rol: así se ve cuál abre cada operación. */
const ROLES: Record<string, PermissionMap> = {
  comprador: { purchases: ['read', 'create'] },
  bodega: { purchases: ['read', 'update'] },
  aprobador: { purchases: ['read', 'approve'] },
  anulador: { purchases: ['read', 'cancel'] },
  tesorero: { finance: ['read', 'create'] },
  contador: { finance: ['read', 'approve'] },
  altas: { suppliers: ['read', 'create'] },
  editor: { suppliers: ['read', 'update'] },
  archivo: { suppliers: ['read', 'delete'] },
  cajero: { orders: ['read', 'create', 'update', 'cancel'], products: ['read'] }
}
const ALLOWED: Record<string, string[]> = {
  createPurchaseOrder: ['comprador'],
  updatePurchaseOrder: ['comprador'],
  approvePurchaseOrder: ['aprobador'],
  cancelPurchaseOrder: ['anulador'],
  closePurchaseOrder: ['anulador'],
  receiveGoods: ['bodega'],
  reverseGoodsReceipt: ['anulador'],
  registerDirectPurchase: ['aprobador'],
  registerSupplierInvoice: ['aprobador'],
  voidSupplierInvoice: ['anulador'],
  registerSupplierCreditNote: ['aprobador'],
  returnGoodsToSupplier: ['anulador'],
  paySupplier: ['tesorero'],
  applySupplierAdvance: ['tesorero'],
  voidSupplierPayment: ['contador'],
  openInventoryValuation: ['contador'],
  upsertSupplierProduct: ['bodega', 'editor'],
  removeSupplierProduct: ['bodega', 'editor'],
  createThirdParty: ['altas'],
  updateThirdParty: ['editor'],
  restoreThirdParty: ['editor'],
  scheduleThirdPartyTaxProfile: ['editor'],
  archiveThirdParty: ['archivo']
}
const names = Object.keys(ALLOWED)
const executed = jest.fn()
const wrapped = applyAuthorization({
  Query: {}, Mutation: Object.fromEntries(names.map(name => [name, async () => { executed(name)

 return 'ALLOWED' }]))
}) as { Mutation: Record<string, (...args: unknown[]) => Promise<unknown>> }
const run = async (user: string | null, operation: string, store = STORE): Promise<string> => {
  try {
    return String(await wrapped.Mutation[operation](null, {}, { User: user ? { id: user } : undefined, restaurant: store }, {}))
  } catch (error) {
    return String((error as { extensions?: { code?: string } }).extensions?.code ?? (error as Error).message)
  }
}

describe('permisos de compras y proveedores', () => {
  beforeAll(() => {
    for (const [name, permissions] of Object.entries(ROLES)) mockMemberships.set(`${name}@${STORE}`, { isOwner: false, permissions })
    mockMemberships.set(`dueno@${STORE}`, { isOwner: true, permissions: fullPermissions() })
  })
  beforeEach(() => { executed.mockClear() })

  it('la tabla cubre todas las mutaciones de los dos módulos', () => {
    const { purchasesResolvers } = require('../interfaces/graphql/resolvers/purchases.resolver')
    const { thirdPartiesResolvers } = require('@modules/third_parties/interfaces/graphql/resolvers/third-parties.resolver')

    expect([...Object.keys(purchasesResolvers.Mutation), ...Object.keys(thirdPartiesResolvers.Mutation)].sort()).toEqual([...names].sort())
  })

  it.each(names)('%s: solo quien tiene el permiso, el dueño y nunca otro comercio ni sin sesión', async operation => {
    const granted: string[] = []

    for (const role of Object.keys(ROLES)) {
      const result = await run(role, operation)

      if (result === 'ALLOWED') granted.push(role)
      else expect(result).toBe('FORBIDDEN')
    }
    expect(granted.sort()).toEqual([...ALLOWED[operation]].sort())
    expect(executed).toHaveBeenCalledTimes(granted.length)
    expect(await run('dueno', operation)).toBe('ALLOWED')
    executed.mockClear()
    expect(await run('dueno', operation, 'perm-store-b')).toBe('TENANT_ACCESS_DENIED')
    expect(await run(null, operation)).toBe('UNAUTHENTICATED')
    expect(executed).not.toHaveBeenCalled()
  })
})
