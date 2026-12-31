import { canHandleTables, listTableAssignees } from '../table-assignees'

const store = { findOne: jest.fn() }
const role = { findAll: jest.fn() }
const user = { findAll: jest.fn() }
const employee = { findAll: jest.fn() }

jest.mock('@shared/infrastructure/db/sequelize/orm/models', () => ({
  models: {
    Store: { schema: () => store },
    Role: { schema: () => role },
    User: { schema: () => user }
  }
}))
jest.mock('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model', () => ({
  EmployeeStatus: { ACTIVE: 'ACTIVE' },
  SequelizeEmployeeModel: { schema: () => employee }
}))

describe('canHandleTables', () => {
  it('dueño o rol con tables.read; nadie más', () => {
    expect(canHandleTables({ isOwner: true, permissions: {} })).toBe(true)
    expect(canHandleTables({ isOwner: false, permissions: { tables: ['read'] } })).toBe(true)
    expect(canHandleTables({ isOwner: false, permissions: { tables: ['update'], orders: ['read'] } })).toBe(false)
    expect(canHandleTables(null)).toBe(false)
  })
})

describe('listTableAssignees', () => {
  beforeEach(() => {
    store.findOne.mockResolvedValue({ id: 'owner' })
    role.findAll.mockResolvedValue([
      { idRole: 'waiter', name: 'Mesero', permissions: { tables: ['read', 'update'] } },
      { idRole: 'cook', name: 'Cocina', permissions: { products: ['read'] } },
      { idRole: 'fake', name: 'superadmin', permissions: { tables: ['read'] } }
    ])
    employee.findAll.mockResolvedValue([
      { idUser: 'w1', idRole: 'waiter', status: 'ACTIVE', eState: 1 },
      { idUser: 'w2', idRole: 'waiter', status: 'ACTIVE', eState: 0 },
      { idUser: 'c1', idRole: 'cook', status: 'ACTIVE', eState: 1 },
      { idUser: 's1', idRole: 'fake', status: 'ACTIVE', eState: 1 },
      { idUser: 'r1', idRole: 'deleted-role', status: 'ACTIVE', eState: 1 }
    ])
    user.findAll.mockImplementation(async ({ where }: { where: { id: string[] } }) =>
      where.id.map(id => ({ id, name: id === 'owner' ? 'Ana' : id === 'w1' ? 'Beto' : null })))
  })

  it('dueño + empleados activos cuyo rol atiende mesas; solo id y nombre', async () => {
    const result = await listTableAssignees('store-1')

    expect(result).toEqual([{ userId: 'owner', name: 'Ana' }, { userId: 'w1', name: 'Beto' }])
    expect(employee.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { idStore: 'store-1', status: 'ACTIVE' } }))
  })

  it('tenant sin tablas de empleados: solo el dueño', async () => {
    employee.findAll.mockRejectedValue(new Error('no such table'))
    expect(await listTableAssignees('store-1')).toEqual([{ userId: 'owner', name: 'Ana' }])
  })

  it('tienda inexistente: vacío', async () => {
    store.findOne.mockResolvedValue(null)
    expect(await listTableAssignees('nope')).toEqual([])
  })
})
