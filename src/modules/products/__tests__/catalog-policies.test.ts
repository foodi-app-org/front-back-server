/** @jest-environment node */
import { enforcePolicy } from '@shared/infrastructure/authorization/authorize'
import { MUTATION_POLICIES } from '@shared/infrastructure/authorization/operation-policies'

const STORE = 'store-catalog'
const mockMember = { permissions: {} as Record<string, string[]> }

jest.mock('@shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('@shared/infrastructure/authorization/access-resolver'),
  // Solo trabaja en `store-catalog`.
  getMembership: jest.fn(async (_context: object, _user: string, idStore: string) => idStore === 'store-catalog' ? { idStore, isOwner: false, permissions: mockMember.permissions } : null)
}))
jest.mock('@modules/device_pairing/main/device-pairing.factory', () => ({ devicePairing: () => ({ assertAllowed: async () => undefined }), announceEmployeeEntry: () => undefined }))

/** Categorías y grupos de opciones por rol y por comercio: alcanza el permiso justo; ni el de al lado ni otro comercio. */
const run = async (operation: string, permissions: Record<string, string[]>, restaurant = STORE) => {
  mockMember.permissions = permissions
  await enforcePolicy(MUTATION_POLICIES[operation], { restaurant, User: { id: 'u-1' } } as unknown as Parameters<typeof enforcePolicy>[1])
}
const CASHIER = { products: ['read'], categories: ['read'], sales: ['read', 'create'], orders: ['read', 'create'] }
const editsProducts = { products: ['update'] }
const editsCategories = { categories: ['update'] }
const CASES: Array<[string, Record<string, string[]>, Record<string, string[]>]> = [
  ['updatedProducts', { categories: ['create'] }, editsProducts],
  ['editOneCategoryProduct', editsCategories, { categories: ['create'] }],
  ['setImageCategoryProduct', editsCategories, editsProducts],
  ['removeImageCategoryProduct', editsCategories, editsProducts],
  ['restoreCategoryProduct', editsCategories, { categories: ['delete'] }],
  ['archiveCategoryProduct', { categories: ['delete'] }, editsCategories],
  ...['removeImageExtraProduct', 'DeleteExtProductFoodsOptional', 'updateExtProductOptional', 'updateExtProductSubOptional', 'DeleteExtFoodSubsOptional', 'editExtFoodSubsOptional']
    .map(name => [name, editsProducts, { products: ['create'], categories: ['update'] }] as [string, Record<string, string[]>, Record<string, string[]>])
]

describe('permisos de categorías y grupos de opciones', () => {
  it.each(CASES)('%s: alcanza su permiso; el cajero, un permiso vecino y otro comercio no', async (operation, enough, neighbour) => {
    await expect(run(operation, enough)).resolves.toBeUndefined()
    for (const permissions of [CASHIER, neighbour, {}]) await expect(run(operation, permissions)).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    await expect(run(operation, enough, 'otro-comercio')).rejects.toThrow()
  })
})
