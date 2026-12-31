/** @jest-environment node */
import { enforcePolicy } from '@shared/infrastructure/authorization/authorize'
import { MUTATION_POLICIES } from '@shared/infrastructure/authorization/operation-policies'

const mockMember = { permissions: {} as Record<string, string[]> }

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_user: string, idStore: string) => ({ idStore, isOwner: false, permissions: mockMember.permissions }))
}))
jest.mock('@modules/device_pairing/main/device-pairing.factory', () => ({ devicePairing: () => ({ assertAllowed: async () => undefined }), announceEmployeeEntry: () => undefined }))

/** Quién puede hacer cada cambio de catálogo e inventario: el permiso justo alcanza y el de leer no. */
const STORE = 'store-policies'
const as = (permissions: Record<string, string[]>) => {
  mockMember.permissions = permissions

  return { restaurant: STORE, User: { id: 'u-1' } } as unknown as Parameters<typeof enforcePolicy>[1]
}
const READER = { products: ['read'], inventory: ['read'], sales: ['read', 'create'] }
const editor = { products: ['update'] }
const creator = { products: ['create'] }
const CASES: Array<[string, Record<string, string[]>]> = [
  ...['editProductFoods', 'updateStatusProduct', 'updateProductCategory', 'setImageProducts', 'registerTagToProduct', 'registerAvailableProduct', 'updateAvailableProduct',
    'editExtraProductFoods', 'deleteExtraProduct', 'updateMultipleExtProduct', 'setImageExtraProduct', 'saveProductRecipe', 'removeProductRecipe'].map(name => [name, editor] as [string, Record<string, string[]>]),
  ...['updateProductFoods', 'createProductImport', 'appendProductImportRows', 'bulkUpdateProductImportRows', 'setProductImportDocuments', 'cancelProductImport', 'discardProductImport'].map(name => [name, creator] as [string, Record<string, string[]>]),
  ['updateMultipleProducts', { products: ['update'] }],
  ['adjustInventoryStock', { inventory: ['update'] }],
  ['holdInventoryLot', { inventory: ['update'] }],
  ['updateManageStock', { inventory: ['update'] }],
  ['restockProduct', { inventory: ['create'] }]
]

describe('permisos de catálogo e inventario', () => {
  it.each(CASES)('%s: el permiso justo alcanza; leer y vender no', async (operation, permissions) => {
    await expect(enforcePolicy(MUTATION_POLICIES[operation], as(permissions))).resolves.toBeUndefined()
    await expect(enforcePolicy(MUTATION_POLICIES[operation], as(READER))).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
  })
})
