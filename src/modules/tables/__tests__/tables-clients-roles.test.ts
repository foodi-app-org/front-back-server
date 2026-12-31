/** @jest-environment node */
/**
 * Rol × operación de mesas y clientes con la política REAL del servidor (applyAuthorization), sin pasar por el front.
 * Lo esperado es la regla de negocio, escrita aquí; no se lee de la tabla de políticas.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { applyAuthorization } from '@shared/infrastructure/authorization/authorize'
import { fullPermissions, type PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

const STORE = 'roles-store-a'
const mockMembers = new Map<string, { isOwner: boolean, permissions: PermissionMap }>()

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_context: unknown, userId: string, idStore: string) => {
    const member = mockMembers.get(`${userId}@${idStore}`)

    return member ? { idStore, userId, eId: null, role: { idRole: null, name: userId }, ...member } : null
  })
}))

const ROLES: Record<string, { isOwner: boolean, permissions: PermissionMap }> = {
  owner: { isOwner: true, permissions: fullPermissions() },
  waiter: { isOwner: false, permissions: { tables: ['read', 'create', 'update'] } },
  viewer: { isOwner: false, permissions: { tables: ['read'], clients: ['read'] } },
  clientEditor: { isOwner: false, permissions: { clients: ['read', 'update'] } },
  // Puede dar de alta clientes, no cambiarlos.
  clientCreator: { isOwner: false, permissions: { clients: ['read', 'create'] } },
  none: { isOwner: false, permissions: {} }
}

for (const [name, member] of Object.entries(ROLES)) mockMembers.set(`${name}@${STORE}`, member)

const CHANGE_TABLE = ['owner', 'waiter']
const ALLOWED: Record<string, string[]> = {
  updateTableSession: CHANGE_TABLE, moveTableSessionItems: CHANGE_TABLE, transferTableSession: CHANGE_TABLE, joinTables: CHANGE_TABLE,
  unlinkTable: CHANGE_TABLE, requestTableBill: CHANGE_TABLE, reopenTableSession: CHANGE_TABLE,
  printTableBill: ['owner', 'waiter', 'viewer'], printTableOrder: ['owner', 'waiter', 'viewer'],
  editOneClient: ['owner', 'clientEditor'], setClientStatus: ['owner', 'clientEditor']
}

describe('Permisos por rol: mesas y clientes', () => {
  const executed: string[] = []
  const guarded = applyAuthorization({
    Mutation: Object.fromEntries(Object.keys(ALLOWED).map(name => [name, async () => { executed.push(name)

 return 'DONE' }]))
  }) as unknown as { Mutation: Record<string, (parent: null, args: object, context: object, info: object) => Promise<string>> }
  const call = async (role: string, name: string, restaurant = STORE): Promise<string> =>
    await guarded.Mutation[name](null, {}, { User: { id: role }, restaurant }, {}).catch((error: { extensions?: { code?: string } }) => String(error.extensions?.code))

  it.each(Object.keys(ALLOWED))('%s: solo la ejecutan los roles con permiso; el resto recibe FORBIDDEN y no se ejecuta', async name => {
    for (const role of Object.keys(ROLES)) {
      executed.length = 0
      const allowed = ALLOWED[name].includes(role)

      expect([role, await call(role, name), executed]).toEqual([role, allowed ? 'DONE' : 'FORBIDDEN', allowed ? [name] : []])
    }
    // El dueño de un comercio no actúa en otro.
    executed.length = 0
    expect(await call('owner', name, 'roles-store-b')).not.toBe('DONE')
    expect(executed).toEqual([])
  })

  it('las operaciones probadas son las que publica el servidor', () => {
    const published = [
      readFileSync(join(__dirname, '../interfaces/graphql/table-sessions.gql'), 'utf8'),
      readFileSync(join(__dirname, '../../clients/interfaces/graphql/types/clients.gql'), 'utf8')
    ].join('\n')

    for (const name of Object.keys(ALLOWED)) expect(published).toMatch(new RegExp(`\\b${name}\\s*\\(`))
  })
})
