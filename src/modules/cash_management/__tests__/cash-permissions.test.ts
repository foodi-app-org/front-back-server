/** @jest-environment node */
/**
 * Permiso de cada operación de caja y gastos con la política REAL (applyAuthorization) y con el control propio de la
 * caja (`permission`). El oráculo es la regla de negocio de cada fila, no la tabla de políticas.
 */
import { applyAuthorization } from '@shared/infrastructure/authorization/authorize'
import { fullPermissions, type PermissionMap } from '@shared/infrastructure/authorization/permission-catalog'

const STORE = 'perm-cash-a'
const mockMemberships = new Map<string, { isOwner: boolean, permissions: PermissionMap }>()

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_ctx: unknown, userId: string, idStore: string) => {
    const membership = mockMemberships.get(`${userId}@${idStore}`)

    return membership ? { idStore, userId, eId: null, role: { idRole: null, name: userId }, ...membership } : null
  })
}))

const ROLES: Record<string, PermissionMap> = {
  consulta: { finance: ['read'] },
  cajero: { finance: ['read', 'create'], orders: ['read', 'create'] },
  cajaPropia: { cash: ['read', 'create'], orders: ['read', 'create'] },
  soloMiraSuCaja: { cash: ['read'] },
  corrector: { finance: ['read', 'update'] },
  supervisor: { finance: ['read', 'approve'] },
  vendedor: { orders: ['read', 'create', 'update', 'cancel'], products: ['read'] },
  comprador: { purchases: ['read', 'create'] },
  aprobador: { purchases: ['read', 'approve'] },
  anulador: { purchases: ['read', 'cancel'] }
}
const ALLOWED: Record<string, string[]> = {
  saveCashRegister: ['corrector'],
  openCashSession: ['cajaPropia', 'cajero'],
  recordCashMovement: ['cajaPropia', 'cajero'],
  recordDeliveryCashPayout: ['cajaPropia', 'cajero'],
  reverseCashMovement: ['corrector'],
  beginCashClose: ['cajaPropia', 'cajero', 'corrector'],
  submitCashCount: ['cajaPropia', 'cajero', 'corrector'],
  recountCashClose: ['cajaPropia', 'cajero', 'corrector'],
  finalizeCashClose: ['cajaPropia', 'cajero', 'corrector'],
  approveCashClose: ['supervisor'],
  registerExpense: ['aprobador', 'cajero'],
  payExpense: ['cajero'],
  voidExpense: ['anulador', 'corrector']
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

describe('permisos de caja y gastos', () => {
  beforeAll(() => {
    for (const [name, permissions] of Object.entries(ROLES)) mockMemberships.set(`${name}@${STORE}`, { isOwner: false, permissions })
    mockMemberships.set(`dueno@${STORE}`, { isOwner: true, permissions: fullPermissions() })
  })
  beforeEach(() => { executed.mockClear() })

  it('la tabla cubre todas las mutaciones de gastos', () => {
    const { expensesResolvers } = require('@modules/expenses/interfaces/graphql/resolvers/expenses.resolver')

    expect(names).toEqual(expect.arrayContaining(Object.keys(expensesResolvers.Mutation)))
  })

  it.each(names)('%s: solo los roles que deben, el dueño y nunca otro comercio ni sin sesión', async operation => {
    const granted: string[] = []

    for (const role of Object.keys(ROLES)) {
      const result = await run(role, operation)

      if (result === 'ALLOWED') granted.push(role)
      else expect(result).toBe('FORBIDDEN')
    }
    expect(granted.sort()).toEqual([...ALLOWED[operation]].sort())
    expect(await run('dueno', operation)).toBe('ALLOWED')
    executed.mockClear()
    for (const outsider of [await run('dueno', operation, 'perm-cash-b'), await run(null, operation)]) expect(outsider).not.toBe('ALLOWED')
    expect(executed).not.toHaveBeenCalled()
  })
})
