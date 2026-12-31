/** @jest-environment node */
const create = jest.fn(async () => ({ success: true, message: 'ok', data: { pId: 'p-new' } }))
const edit = jest.fn()

jest.mock('../main/factories/products-services.factory', () => ({
  ProductServicesTenantFactory: () => ({ create: { execute: create }, edit: { execute: edit } }),
  ProductServicesPublicFactory: {}
}))

import { canManageStoreSettings } from '@shared/infrastructure/authorization/authorize'

import { productResolvers as productsResolver } from '../interfaces/graphql/resolvers/products.resolver'

/**
 * R2.08 (SEC-4/UX-13/PRF-10): taxCode/priceIncludesTax exigen el criterio de StoreSettings
 * (propietario + settings:update) en crear, editar y masivo; el resto sigue con products:update.
 */
const ctx = (isOwner: boolean, permissions: Record<string, string[]>) => ({
  restaurant: 'store-1',
  User: { id: 'u-1' },
  access: { isOwner, permissions }
}) as never
const owner = ctx(true, { settings: ['update'], products: ['update', 'create'] })
const employee = ctx(false, { products: ['update', 'create'] })
const Mutation = productsResolver.Mutation as unknown as Record<string, (...args: unknown[]) => Promise<any>>

describe('R2.08: permiso fiscal del producto', () => {
  beforeEach(() => { create.mockClear(); edit.mockReset() })

  it('canManageStoreSettings: propietario con settings:update sí; empleado o propietario sin permiso no', () => {
    expect(canManageStoreSettings(owner)).toBe(true)
    expect(canManageStoreSettings(employee)).toBe(false)
    expect(canManageStoreSettings(ctx(true, {}))).toBe(false)
    expect(canManageStoreSettings(ctx(false, { settings: ['update'] }))).toBe(false)
  })

  it('editar: el resolver pasa canEditTax según el rol y responde FORBIDDEN', async () => {
    edit.mockResolvedValue({ success: false, message: 'x', data: null, code: 'FORBIDDEN' })
    await expect(Mutation.editProductFoods({}, { input: { pId: 'p-1', taxCode: 'INC_8' } }, employee))
      .rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(edit).toHaveBeenCalledWith(expect.anything(), { actorId: 'u-1', canEditTax: false, canApprove: false, expected: undefined })

    edit.mockResolvedValue({ success: true, message: 'ok', data: {} })
    await expect(Mutation.editProductFoods({}, { input: { pId: 'p-1', pName: 'Nuevo' } }, owner)).resolves.toMatchObject({ success: true })
    expect(edit).toHaveBeenLastCalledWith(expect.anything(), { actorId: 'u-1', canEditTax: true, canApprove: false, expected: undefined })
  })

  it('masivo: una fila con taxCode sin permiso rechaza el lote sin crear nada', async () => {
    await expect(Mutation.updateMultipleProducts({}, { input: [{ pName: 'A' }, { pName: 'B', taxCode: 'IVA_19' }] }, employee))
      .rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
    expect(create).not.toHaveBeenCalled()
  })

  it('crear: heredar (null u omitido, como envía buildProductTaxInput) no exige permiso fiscal', async () => {
    const valid = { pName: 'Arepa', ProPrice: 1000, carProId: 'cat-1' }

    for (const tax of [{ taxCode: null, priceIncludesTax: null }, { taxCode: '', priceIncludesTax: null }, {}]) {
      create.mockClear()
      const outcome = await Mutation.updateProductFoods({}, { input: { ...valid, ...tax } }, employee)
        .catch((error: { extensions?: { code?: string } }) => error)

      expect((outcome as { extensions?: { code?: string } })?.extensions?.code).not.toBe('FORBIDDEN')
      expect(create).toHaveBeenCalledTimes(1)
    }
  })

  it('crear: IVA_19 (o priceIncludesTax explícito) sin permiso → FORBIDDEN y no crea', async () => {
    for (const tax of [{ taxCode: 'IVA_19', priceIncludesTax: null }, { taxCode: null, priceIncludesTax: false }]) {
      create.mockClear()
      await expect(Mutation.updateProductFoods({}, { input: { pName: 'A', ProPrice: 1000, ...tax } }, employee))
        .rejects.toMatchObject({ extensions: { code: 'FORBIDDEN' } })
      expect(create).not.toHaveBeenCalled()
    }
  })
})

describe('N25: updateProductFoods respeta stock y manageStock enviados', () => {
  beforeEach(() => { create.mockClear() })
  const valid = { pName: 'Arepa', ProPrice: 1000, carProId: 'cat-1' }
  const sent = () => (create.mock.calls[0] as unknown[])[0] as { stock: number, manageStock: boolean }

  it('stock 0 queda en 0 (sin RESTOCK inicial fantasma de +1)', async () => {
    await Mutation.updateProductFoods({}, { input: { ...valid, manageStock: true, stock: 0 } }, employee)
    expect(sent()).toMatchObject({ stock: 0, manageStock: true })
  })

  it('manageStock false no se fuerza a true', async () => {
    await Mutation.updateProductFoods({}, { input: { ...valid, manageStock: false } }, employee)
    expect(sent()).toMatchObject({ stock: 0, manageStock: false })
  })

  it('sin manageStock ni stock usa los defaults del alta (true, 0) y respeta un stock 7', async () => {
    await Mutation.updateProductFoods({}, { input: { ...valid } }, employee)
    expect(sent()).toMatchObject({ stock: 0, manageStock: true })
    create.mockClear()
    await Mutation.updateProductFoods({}, { input: { ...valid, stock: 7 } }, employee)
    expect(sent()).toMatchObject({ stock: 7, manageStock: true })
  })
})
