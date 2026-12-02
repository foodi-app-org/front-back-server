/** @jest-environment node */
const findById = jest.fn()
const edit = jest.fn(async () => ({ success: true, message: 'ok', data: {} }))
const getOne = jest.fn()
const taxProfile = { taxEnabled: true }
jest.mock('@modules/taxes/infrastructure/load-tax-profile', () => ({ loadTaxProfile: jest.fn(async () => ({ ...taxProfile })) }))
jest.mock('../main/factories/products-services.factory', () => ({
  ProductServicesTenantFactory: () => ({ findById: { execute: findById }, edit: { execute: edit } }),
  ProductServicesPublicFactory: {}
}))
jest.mock('../../category_products/main/factories/category_products-services.factory', () => ({
  CategoryProductRepositoryServicesTenantFactory: () => ({ getOne: { execute: getOne } })
}))

import { productResolvers } from '../interfaces/graphql/resolvers/products.resolver'

/**
 * RT-06-03 (R2.08): cambiar la categoría de un producto que hereda el impuesto cambia su impuesto
 * efectivo; exige propietario + settings:update igual que editar taxCode. Sin cambio fiscal, no.
 */
const ctx = (isOwner: boolean, permissions: Record<string, string[]>) => ({ restaurant: 'store-1', User: { id: 'u-1' }, access: { isOwner, permissions } }) as never
const owner = ctx(true, { settings: ['update'], products: ['update'] })
const employee = ctx(false, { products: ['update'], categories: ['update'] })
const Mutation = productResolvers.Mutation as unknown as Record<string, (...args: unknown[]) => Promise<any>>

const CATEGORIES: Record<string, { carProId: string, taxCode: string | null, eaId: string | null }> = {
  plain: { carProId: 'plain', taxCode: null, eaId: null },
  plain2: { carProId: 'plain2', taxCode: '  ', eaId: null },
  iva: { carProId: 'iva', taxCode: 'IVA_19', eaId: null },
  resto: { carProId: 'resto', taxCode: null, eaId: 'ea-5611' }
}
const product = (taxCode: string | null, carProId = 'plain') => findById.mockResolvedValue({ success: true, data: { pId: 'p-1', taxCode, carProId } })

describe('RT-06-03: mover de categoría cambia el impuesto heredado', () => {
  beforeEach(() => {
    findById.mockReset(); edit.mockClear(); getOne.mockReset(); taxProfile.taxEnabled = true
    getOne.mockImplementation(async (id: string) => CATEGORIES[id] ?? null)
  })

  it.each([
    ['updateProductCategory', (carProId: string) => [{}, { pId: 'p-1', carProId }]],
    ['editProductFoods', (carProId: string) => [{}, { input: { pId: 'p-1', carProId } }]]
  ] as const)('%s: empleado sin settings.update → FORBIDDEN si cambia taxCode o actividad; nada se edita', async (name, args) => {
    for (const target of ['iva', 'resto']) {
      product(null)
      await expect(Mutation[name](...args(target), employee)).rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    }
    expect(edit).not.toHaveBeenCalled()
  })

  it('empleado: sin diferencia fiscal (vacío ≡ en blanco), misma categoría o producto con taxCode propio → permitido', async () => {
    product(null)
    await expect(Mutation.updateProductCategory({}, { pId: 'p-1', carProId: 'plain2' }, employee)).resolves.toMatchObject({ success: true })
    product(null, 'iva')
    await expect(Mutation.updateProductCategory({}, { pId: 'p-1', carProId: 'iva' }, employee)).resolves.toMatchObject({ success: true })
    product('INC_8')
    await expect(Mutation.updateProductCategory({}, { pId: 'p-1', carProId: 'iva' }, employee)).resolves.toMatchObject({ success: true })
    expect(edit).toHaveBeenCalledTimes(3)
  })

  it('tienda sin impuestos activos (taxEnabled=false): el empleado puede mover el producto de categoría', async () => {
    taxProfile.taxEnabled = false
    product(null)
    await expect(Mutation.updateProductCategory({}, { pId: 'p-1', carProId: 'iva' }, employee)).resolves.toMatchObject({ success: true })
    await expect(Mutation.editProductFoods({}, { input: { pId: 'p-1', carProId: 'resto' } }, employee)).resolves.toMatchObject({ success: true })
    expect(edit).toHaveBeenCalledTimes(2)
  })

  it('propietario con settings.update sí puede (ni siquiera consulta el producto)', async () => {
    await expect(Mutation.updateProductCategory({}, { pId: 'p-1', carProId: 'iva' }, owner)).resolves.toMatchObject({ success: true })
    expect(findById).not.toHaveBeenCalled()
  })

  it('editProductFoods sin carProId no consulta categorías', async () => {
    await expect(Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'X' } }, employee)).resolves.toMatchObject({ success: true })
    expect(findById).not.toHaveBeenCalled()
  })
})
