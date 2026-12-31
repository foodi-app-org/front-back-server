/** @jest-environment node */
/**
 * Permisos de la familia de ventas con la política real del servidor (applyAuthorization). El esperado es la regla de
 * negocio por rol, no la tabla de políticas; el resolver centinela demuestra que un rechazo no llega a ejecutar nada.
 */
import { applyAuthorization } from '@shared/infrastructure/authorization/authorize'
import type { PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

const STORE = 'store-perm'
const ROLES: Record<string, PermissionMap> = {
  waiter: { orders: ['read', 'create', 'update'], tables: ['read', 'create', 'update'] } as PermissionMap,
  supervisor: { orders: ['read', 'create', 'update', 'cancel'], tables: ['read', 'create', 'update', 'approve', 'cancel'], refunds: ['read', 'create', 'cancel', 'approve'], clients: ['read', 'create', 'update', 'delete'], settings: ['read', 'update'] } as PermissionMap,
  reader: { orders: ['read'], tables: ['read'], refunds: ['read'], clients: ['read'] } as PermissionMap
}

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_context: unknown, userId: string, idStore: string) => ROLES[userId] && idStore === 'store-perm'
    ? { idStore, userId, eId: null, isOwner: false, role: { idRole: null, name: userId }, permissions: ROLES[userId] } : null)
}))

const A = 'ALLOWED', F = 'FORBIDDEN'
/** operación → [mesero, supervisor, solo lectura] */
const EXPECTED: Array<[string, string, string, string]> = [
  ['voidTableSessionItem', F, A, F],
  ['repriceTableSession', F, A, F],
  ['openTableSession', A, A, F],
  ['storeTablesCreate', F, A, F],
  ['updateStoreTable', F, A, F],
  ['saveFloorLayout', F, A, F],
  ['moveOrderBoardStatus', A, A, F],
  ['setOrderBoardColumnSort', F, A, F],
  ['requestSaleRefund', F, A, F],
  ['cancelSaleRefund', F, A, F],
  ['confirmExternalSaleRefund', F, A, F],
  ['requestFullSaleCancellation', F, A, F],
  ['withdrawPendingSaleCancellation', F, A, F],
  ['requestCancellationManualReview', F, A, F],
  ['recoverStuckSaleCancellation', F, A, F],
  ['registerCancellationCreditNote', F, A, F],
  ['createClients', A, A, F],
  ['deleteClient', F, A, F]
]

describe('Permisos de la familia de ventas', () => {
  const executed = jest.fn()
  const wrapped = applyAuthorization({
    Mutation: Object.fromEntries(EXPECTED.map(([name]) => [name, async () => { executed(name)

 return A }]))
  } as never) as unknown as { Mutation: Record<string, (...args: unknown[]) => Promise<string>> }

  it.each(EXPECTED)('%s: mesero %s, supervisor %s, solo lectura %s', async (operation, ...expected) => {
    executed.mockClear()
    const outcome = await Promise.all(['waiter', 'supervisor', 'reader'].map(id =>
      wrapped.Mutation[operation](null, {}, { User: { id }, restaurant: STORE }, {}).catch((error: { extensions?: { code?: string } }) => error.extensions?.code)))

    expect(outcome).toEqual(expected)
    expect(executed).toHaveBeenCalledTimes(expected.filter(x => x === A).length)
  })
})
