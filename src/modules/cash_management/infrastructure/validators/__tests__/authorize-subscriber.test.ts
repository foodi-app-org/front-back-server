import { currentAuthVersion } from '@modules/auth/infrastructure/services/auth-version.service'
import { JwtTokenService } from '@modules/auth/infrastructure/services/jwt-token.service'
import { getMembership, type StoreMembership } from '@shared/infrastructure/authorization/access-resolver'
import { QUERY_POLICIES } from '@shared/infrastructure/authorization/operation-policies'

import {
 authorizeCashSubscriber, authorizeSubscriber, authorizeSubscription
} from '../cash-access'

jest.mock('@modules/auth/infrastructure/services/jwt-token.service', () => ({
  JwtTokenService: jest.fn().mockImplementation(() => ({ verify: () => ({ sub: 'user-1', type: 'access' }) }))
}))
jest.mock('@modules/auth/infrastructure/services/auth-version.service', () => ({
  currentAuthVersion: jest.fn(async () => 0),
  tokenAuthVersion: jest.fn(() => 0)
}))
jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn()
}))

const STORE = 'store-1'
const params = { authorization: 'Bearer token', restaurant: STORE }
const member = (permissions: StoreMembership['permissions'], isOwner = false): StoreMembership => ({
  idStore: STORE, userId: 'user-1', isOwner, eId: null, role: { idRole: 'r1', name: 'Mesero' }, permissions
})

describe('authorizeSubscriber', () => {
  beforeEach(() => jest.mocked(getMembership).mockReset())

  it('devuelve la membresía cargada por la política (base del alcance por evento)', async () => {
    const access = member({ tables: ['read', 'read_all'], orders: ['create'] })

    jest.mocked(getMembership).mockResolvedValue(access)
    const result = await authorizeSubscriber(params, STORE, QUERY_POLICIES.tableFloor)

    expect(result).toEqual({ userId: 'user-1', access })
    expect(getMembership).toHaveBeenCalledTimes(1)
    expect(jest.mocked(getMembership).mock.calls[0].slice(1)).toEqual(['user-1', STORE])
  })

  it('sin membresía rechaza (no devuelve access null como permitido)', async () => {
    jest.mocked(getMembership).mockResolvedValue(null)
    await expect(authorizeSubscriber(params, STORE, QUERY_POLICIES.tableFloor)).rejects.toThrow()
  })

  it('sin el permiso de la política rechaza', async () => {
    jest.mocked(getMembership).mockResolvedValue(member({ products: ['read'] }))
    await expect(authorizeSubscriber(params, STORE, QUERY_POLICIES.tableFloor)).rejects.toThrow()
  })

  it('otro comercio en el payload de conexión: INVALID_TENANT antes de cargar membresía', async () => {
    await expect(authorizeSubscriber({ ...params, restaurant: 'other' }, STORE)).rejects.toMatchObject({ extensions: { code: 'INVALID_TENANT' } })
    expect(getMembership).not.toHaveBeenCalled()
  })

  it('con la caja propia recibe los avisos de caja (sin datos) y no los de otras áreas', async () => {
    jest.mocked(getMembership).mockResolvedValue(member({ cash: ['read', 'create'] }))
    await expect(authorizeCashSubscriber(params, STORE)).resolves.toBe('user-1')
    await expect(authorizeSubscriber(params, STORE, QUERY_POLICIES.tableFloor)).rejects.toThrow()
    await expect(authorizeSubscriber(params, STORE, QUERY_POLICIES.inventoryAvailability)).rejects.toThrow()
  })

  it('authorizeCashSubscriber conserva su contrato (userId)', async () => {
    jest.mocked(getMembership).mockResolvedValue(member({ finance: ['read'] }))
    await expect(authorizeCashSubscriber(params, STORE)).resolves.toBe('user-1')
  })
})

describe('authorizeSubscription', () => {
  const allowed = member({ orders: ['read'] })
  const open = async () => await authorizeSubscription(params, STORE, QUERY_POLICIES.newStoreOrder)

  beforeEach(() => { jest.mocked(getMembership).mockReset().mockResolvedValue(allowed) })

  it('sin token válido no se abre; una vez abierta, recheck no depende del vencimiento del token', async () => {
    const { userId, recheck } = await open()

    expect(userId).toBe('user-1')
    jest.mocked(JwtTokenService).mockImplementation(() => ({ verify: () => { throw new Error('jwt expired') } }) as never)
    try {
      await expect(recheck()).resolves.toBeDefined()
      await expect(open()).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } })
    } finally {
      jest.mocked(JwtTokenService).mockImplementation(() => ({ verify: () => ({ sub: 'user-1', type: 'access' }) }) as never)
    }
  })

  it('recheck rechaza al empleado retirado, sin permiso o con la sesión revocada', async () => {
    const { recheck } = await open()

    jest.mocked(getMembership).mockResolvedValueOnce(null)
    await expect(recheck()).rejects.toThrow()
    jest.mocked(getMembership).mockResolvedValueOnce(member({ products: ['read'] }))
    await expect(recheck()).rejects.toThrow()
    jest.mocked(currentAuthVersion).mockResolvedValueOnce(1)
    await expect(recheck()).rejects.toMatchObject({ extensions: { code: 'UNAUTHENTICATED' } })
    await expect(recheck()).resolves.toBeDefined()
  })
})
