/** @jest-environment node */
import type { GraphQLContext } from '../../../types/context'
import { applyAuthorization } from '../authorize'
import {
 enforceLicenseGate, OPEN_WITHOUT_PLAN, registerLicenseWriteChecker
} from '../license-gate'
import { MUTATION_POLICIES } from '../operation-policies'

jest.mock('../access-resolver', () => ({
  isValidStoreId: () => true,
  getMembership: async () => ({ idStore: 's1', isOwner: true, permissions: {} })
}))

const context = { access: { idStore: 's1' } } as unknown as GraphQLContext
const checker = jest.fn(async (_idStore: string, _mutation: string): Promise<string | null> => 'Sin plan')

beforeEach(() => { checker.mockClear(); registerLicenseWriteChecker(checker) })
afterAll(() => { registerLicenseWriteChecker(null) })

describe('compuerta de plan', () => {
  it('solo lista mutaciones que existen', () => {
    expect([...OPEN_WITHOUT_PLAN].filter(name => !(name in MUTATION_POLICIES))).toEqual([])
  })

  it.each([
    'updateProductFoods', 'updatedProducts', 'createClients', 'createOrder', 'registerShoppingCart', 'openCashSession', 'storeTablesCreate',
    'inviteEmployee', 'registerExpense', 'registerSupplierInvoice', 'confirmProductImport', 'updateStoreInfo', 'setStoreSchedule', 'mutacionNueva'
  ])('sin plan rechaza %s', async name => {
    await expect(enforceLicenseGate(name, context)).rejects.toMatchObject({ message: 'Sin plan', extensions: { code: 'LICENSE_REQUIRED' } })
  })

  it.each([
    'startLicenseCheckout', 'refreshLicense', 'registerSalesStore', 'cancelTableSession', 'finalizeCashClose', 'requestSaleRefund',
    'clearPrinterQueue', 'authorizeFiscalCredential'
  ])('sin plan deja %s', async name => {
    await expect(enforceLicenseGate(name, context)).resolves.toBeUndefined()
    expect(checker).not.toHaveBeenCalled()
  })

  it('con plan, sin comercio activo o sin módulo de licencias no rechaza', async () => {
    checker.mockResolvedValueOnce(null)
    await expect(enforceLicenseGate('createClients', context)).resolves.toBeUndefined()
    await expect(enforceLicenseGate('createClients', { access: null } as unknown as GraphQLContext)).resolves.toBeUndefined()
    registerLicenseWriteChecker(null)
    await expect(enforceLicenseGate('createClients', context)).resolves.toBeUndefined()
  })

  it('se aplica a las mutaciones envueltas y nunca a las consultas', async () => {
    const run = jest.fn(async () => 'ok')
    const wrapped = applyAuthorization({ Query: { licenseStatus: run }, Mutation: { deleteStore: run, updateStoreLegalProfile: run } }) as unknown as
      Record<'Query' | 'Mutation', Record<string, (...args: unknown[]) => Promise<unknown>>>
    const ctx = { User: { id: 'u1' }, restaurant: 's1' }

    await expect(wrapped.Query.licenseStatus(null, {}, ctx, null)).resolves.toBe('ok')
    await expect(wrapped.Mutation.deleteStore(null, {}, ctx, null)).resolves.toBe('ok')
    await expect(wrapped.Mutation.updateStoreLegalProfile(null, {}, ctx, null)).rejects.toMatchObject({ extensions: { code: 'LICENSE_REQUIRED' } })
    expect(run).toHaveBeenCalledTimes(2)
  })
})
