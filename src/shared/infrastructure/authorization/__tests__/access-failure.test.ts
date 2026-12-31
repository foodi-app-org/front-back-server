/** @jest-environment node */
const find = { store: jest.fn(), stores: jest.fn(), role: jest.fn(), employee: jest.fn(), index: jest.fn() }
const schema = (methods: Record<string, unknown>) => ({ schema: () => methods })

jest.mock('../../db/sequelize/orm/models', () => ({ models: { Store: { schema: () => ({ findOne: find.store, findAll: find.stores }) }, Role: { schema: () => ({ findOne: find.role }) } } }))
jest.mock('../../../../modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model', () => ({ SequelizeEmployeeModel: schema({ findOne: (...args: unknown[]) => find.employee(...args) }), EmployeeStatus: { ACTIVE: 'ACTIVE' } }))
jest.mock('../../../../modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model', () => ({ SequelizeStoreMembershipModel: schema({ findAll: (...args: unknown[]) => find.index(...args) }) }))

import { isMissingTable } from '../../db/sequelize/missing-table'
import {
 accessStatusOf, listUserStores, resolveMembership
} from '../access-resolver'
import { loadAccess } from '../authorize'

const STORE = 'tienda-1'
const busy = Object.assign(new Error('SQLITE_BUSY: database is locked'), { name: 'SequelizeTimeoutError' })
const missing = [new Error('SQLITE_ERROR: no such table: tenant_x.employees'), Object.assign(new Error('relation "tenant_x.employees" does not exist'), { parent: { code: '42P01' } })]

/** Un fallo de la base no es «sin acceso»: ni se niega como si el empleado no perteneciera, ni se concede. */
describe('acceso cuando la base falla', () => {
  beforeEach(() => {
    find.store.mockResolvedValue({ idStore: STORE, id: 'dueño', storeName: 'Tienda' }); find.stores.mockResolvedValue([]); find.index.mockResolvedValue([{ idStore: STORE }])
    find.employee.mockResolvedValue({ eId: 'e1', idRole: 'r1', status: 'ACTIVE', eState: 1 }); find.role.mockResolvedValue({ idRole: 'r1', name: 'Caja', permissions: {} })
  })

  it('solo la tabla inexistente cuenta como tabla inexistente', () => {
    expect(missing.map(isMissingTable)).toEqual([true, true])
    expect([busy, new Error('SQLITE_ERROR: no such column: eState'), Object.assign(new Error('column does not exist'), { parent: { code: '42703' } }), null, undefined].map(isMissingTable)).toEqual([false, false, false, false, false])
  })
  it('fallo transitorio: se propaga en todas las lecturas', async () => {
    find.employee.mockRejectedValue(busy)

    await expect(resolveMembership('empleado', STORE)).rejects.toBe(busy); await expect(listUserStores('empleado')).rejects.toBe(busy); await expect(accessStatusOf('empleado', STORE)).rejects.toBe(busy)
    find.index.mockRejectedValue(busy); await expect(listUserStores('empleado')).rejects.toBe(busy)
  })
  it('sin tabla: el empleado no tiene acceso y el dueño sí', async () => {
    for (const error of missing) {
      find.employee.mockRejectedValue(error); find.index.mockRejectedValue(error)
      expect(await resolveMembership('empleado', STORE)).toBeNull(); expect(await resolveMembership('dueño', STORE)).toMatchObject({ isOwner: true, eId: null })
      expect([await listUserStores('empleado'), await accessStatusOf('empleado', STORE)]).toEqual([[], 'NONE'])
    }
  })
  it('un error propagado nunca concede: la operación falla sin acceso en el contexto', async () => {
    find.employee.mockRejectedValue(busy); const context = { User: { id: 'empleado' }, restaurant: STORE } as any

    await expect(loadAccess(context)).rejects.toBe(busy); expect(context.access).toBeUndefined()
  })
})
