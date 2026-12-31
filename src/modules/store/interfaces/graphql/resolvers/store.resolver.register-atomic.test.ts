/** @jest-environment node */
const createStore = jest.fn()
const deleteStore = jest.fn()
const validateLegal = jest.fn()
const saveLegal = jest.fn()

jest.mock('../../../infrastructure/services', () => ({ StoreServicesPublic: { create: { execute: createStore }, delete: { execute: deleteStore } } }))
jest.mock('../../../../merchant_legal/infrastructure/services', () => ({
  MerchantLegalServices: { saveStoreLegalProfile: { validate: validateLegal, execute: saveLegal } }
}))

import { storeResolvers } from './store.resolver'

/** R2.10 (ONB-14): un fallo al guardar el perfil legal no deja una tienda huérfana (compensación). */
describe('newRegisterStore: alta de tienda + perfil legal', () => {
  const register = (storeResolvers.Mutation as unknown as Record<string, (...a: unknown[]) => Promise<any>>).newRegisterStore
  const args = { input: { storeName: 'Tienda', legal: { personType: 'NATURAL' } } }
  const context = { User: { id: 'owner-1' } }

  beforeEach(() => {
    jest.resetAllMocks()
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    validateLegal.mockResolvedValue({ valid: true, activities: [{ eaId: 'a1', isPrimary: true }] })
    createStore.mockResolvedValue({ success: true, idStore: 'st-1', token: 't' })
    deleteStore.mockResolvedValue({ success: true })
  })

  it('si el perfil legal falla, elimina la tienda creada y responde STORE_LEGAL_SAVE_FAILED', async () => {
    saveLegal.mockRejectedValue(new Error('db down'))
    const result = await register({}, args, context)

    expect(deleteStore).toHaveBeenCalledWith('st-1', 'owner-1')
    expect(result).toMatchObject({ success: false, code: 'STORE_LEGAL_SAVE_FAILED', compensation: 'ROLLED_BACK', idStore: '' })
  })

  it('D6: si la compensación falla, no dice "se revirtió" y devuelve el comercio pendiente', async () => {
    saveLegal.mockRejectedValue(new Error('db down'))
    deleteStore.mockResolvedValue({ success: false, message: 'Solo el propietario puede eliminar el comercio.' })
    const result = await register({}, args, context)

    expect(result).toMatchObject({ success: false, code: 'STORE_LEGAL_SAVE_FAILED', compensation: 'FAILED', idStore: 'st-1' })
    expect(result.message).not.toMatch(/se revirtió/)
  })

  it('D6: una excepción en la compensación también se informa como FAILED', async () => {
    saveLegal.mockRejectedValue(new Error('db down'))
    deleteStore.mockRejectedValue(new Error('boom'))
    const result = await register({}, args, context)

    expect(result).toMatchObject({ compensation: 'FAILED', idStore: 'st-1' })
    expect(result.message).not.toContain('boom')
  })

  it('D6: tienda borrada con el DROP del schema pendiente → ROLLED_BACK y sin idStore', async () => {
    saveLegal.mockRejectedValue(new Error('db down'))
    deleteStore.mockResolvedValue({ success: true, schemaDropPending: true, message: 'Comercio eliminado.' })
    const result = await register({}, args, context)

    expect(result).toMatchObject({ compensation: 'ROLLED_BACK', idStore: '' })
  })

  it('si el perfil legal se guarda, no compensa', async () => {
    saveLegal.mockResolvedValue({})
    const result = await register({}, args, context)

    expect(deleteStore).not.toHaveBeenCalled()
    expect(result).toMatchObject({ success: true, idStore: 'st-1' })
  })
})
