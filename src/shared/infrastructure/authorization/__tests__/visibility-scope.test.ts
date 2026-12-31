import { fullPermissions } from '../permission-catalog'
import {
 canApproveDiscount, handlesTab, handlesWaitlistOrder, isPersonId, releaseAnomaliesAccess, visibilityScope, visibilityScopes
} from '../visibility-scope'

const access = (permissions: unknown, extra: Partial<{ idStore: string; isOwner: boolean }> = {}) =>
  ({ idStore: 's1', isOwner: false, permissions, ...extra })

describe('releaseAnomaliesAccess', () => {
  const full = { tables: ['read_all'], orders: ['read_all'] }

  it('dueño de la tienda: sí', () => {
    expect(releaseAnomaliesAccess(access({}, { isOwner: true }), 's1')).toBe(true)
  })
  it('read_all en mesas y pedidos + inventory.approve: sí', () => {
    expect(releaseAnomaliesAccess(access({ ...full, inventory: ['update', 'approve'] }), 's1')).toBe(true)
  })
  it('read_all en ambas vistas sin inventory.approve: no', () => {
    expect(releaseAnomaliesAccess(access({ ...full, inventory: ['read', 'update'] }), 's1')).toBe(false)
    expect(releaseAnomaliesAccess(access(full), 's1')).toBe(false)
    expect(releaseAnomaliesAccess(access({ ...full, inventory: 'approve' }), 's1')).toBe(false)
  })
  it('solo una vista con ALL (aunque apruebe inventario): no', () => {
    expect(releaseAnomaliesAccess(access({ tables: ['read_all'], orders: ['read'], inventory: ['approve'] }), 's1')).toBe(false)
    expect(releaseAnomaliesAccess(access({ orders: ['read_all'], inventory: ['approve'] }), 's1')).toBe(false)
  })
  it('acceso de otra tienda o ausente: no (ni siendo dueño allí)', () => {
    expect(releaseAnomaliesAccess(access({ ...full, inventory: ['approve'] }, { idStore: 's2' }), 's1')).toBe(false)
    expect(releaseAnomaliesAccess(access({}, { idStore: 's2', isOwner: true }), 's1')).toBe(false)
    expect(releaseAnomaliesAccess(null, 's1')).toBe(false)
  })
})

describe('visibilityScope', () => {
  it('owner ve todo; sin acceso o de otra tienda: OWN', () => {
    expect(visibilityScope(access({}, { isOwner: true }), 's1', 'tables')).toBe('ALL')
    expect(visibilityScope(null, 's1', 'tables')).toBe('OWN')
    expect(visibilityScope(access({ tables: ['read_all'] }, { idStore: 's2' }), 's1', 'tables')).toBe('OWN')
    expect(visibilityScope(access({}, { idStore: 's2', isOwner: true }), 's1', 'orders')).toBe('OWN')
  })

  it('read_all por vista; approve u otras acciones no conceden visibilidad', () => {
    expect(visibilityScopes(access({ tables: ['read', 'read_all'], orders: ['read'] }), 's1')).toEqual({ tables: 'ALL', orders: 'OWN' })
    expect(visibilityScope(access({ tables: ['read', 'approve', 'update'] }), 's1', 'tables')).toBe('OWN')
    expect(visibilityScope(access({ orders: 'read_all' }), 's1', 'orders')).toBe('OWN')
    expect(visibilityScope(access(Object.create({ tables: ['read_all'] })), 's1', 'tables')).toBe('OWN')
  })

  it('reglas OWN de mesa y pendiente', () => {
    expect(handlesTab({ assignedTo: 'w2', openedBy: 'w1' }, 'w2')).toBe(true)
    expect(handlesTab({ assignedTo: 'w2', openedBy: 'w1' }, 'w1')).toBe(false)
    expect(handlesTab({ assignedTo: null, openedBy: 'w1' }, 'w1')).toBe(true)
    expect(handlesTab({ assignedTo: 'system', openedBy: 'migration' }, 'system')).toBe(false)
    expect(handlesWaitlistOrder({ createdBy: 'c1', claimedBy: 'c2' }, 'c1')).toBe(true)
    expect(handlesWaitlistOrder({ createdBy: 'c1', claimedBy: 'c2' }, 'c2')).toBe(true)
    expect(handlesWaitlistOrder({ createdBy: 'c1', claimedBy: null }, 'c3')).toBe(false)
    expect(isPersonId(' ')).toBe(false)
  })
})

describe('migración read_all (compatibilidad de roles existentes)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { withReadAll } = require('../../../../modules/roles/infrastructure/db/sequelize/migrations/dml/20261130120000-roles-read-all-scope') as typeof import('../../../../modules/roles/infrastructure/db/sequelize/migrations/dml/20261130120000-roles-read-all-scope')

  it('conserva el comportamiento: quien leía mesas o ventas recibe read_all; el resto no', () => {
    expect(withReadAll({ tables: ['read', 'update'], orders: ['create'] }, false)).toEqual({ tables: ['read', 'update', 'read_all'], orders: ['create', 'read_all'] })
    expect(withReadAll({ products: ['read'] }, false)).toEqual({ products: ['read'] })
    expect(withReadAll({ tables: ['read', 'read_all'] }, false)).toEqual({ tables: ['read', 'read_all'] })
    expect(withReadAll({}, true).tables).toContain('read_all')
  })
})

describe('canApproveDiscount (D-12)', () => {
  it('dueño (access del resolver: isOwner + catálogo completo) u orders.approve; sin access u otra tienda → no', () => {
    expect(canApproveDiscount({ idStore: 's1', isOwner: true, permissions: fullPermissions() } as never, 's1')).toBe(true)
    expect(fullPermissions().orders).toContain('approve')
    expect(canApproveDiscount({ idStore: 's1', isOwner: false, permissions: { orders: ['create', 'approve'] } } as never, 's1')).toBe(true)
    expect(canApproveDiscount({ idStore: 's1', isOwner: false, permissions: { orders: ['create'] } } as never, 's1')).toBe(false)
    expect(canApproveDiscount(null, 's1')).toBe(false)
    expect(canApproveDiscount({ idStore: 's2', isOwner: true, permissions: fullPermissions() } as never, 's1')).toBe(false)
  })
})
