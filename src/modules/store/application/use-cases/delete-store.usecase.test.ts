import { DELETE_STORE_ERROR_MESSAGE, DeleteStoreUseCase } from './delete-store.usecase'

/** D6: respuestas del borrado de tienda sin detalles internos. */
describe('DeleteStoreUseCase', () => {
  const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() }
  const repo = (deleteStoreCompletely: jest.Mock) => ({ findById: jest.fn(async () => ({ id: 'owner-1' })), deleteStoreCompletely }) as never

  it('DROP pendiente tras el commit: success con aviso, sin nombre de schema', async () => {
    const result = await new DeleteStoreUseCase(repo(jest.fn(async () => ({ storesDeleted: 1, usersDeleted: 0, schemaDropPending: true }))), logger as never)
      .execute('st-1', 'owner-1')

    expect(result).toMatchObject({ success: true, schemaDropPending: true, storesDeleted: 1 })
    expect(result.message).toContain('terminará más tarde')
    expect(result.message).not.toMatch(/store_|schema|tenant/i)
  })

  it('error interno: mensaje de usuario, el detalle solo va al log', async () => {
    const result = await new DeleteStoreUseCase(repo(jest.fn(async () => { throw new Error('Failed to delete store st-1: relation "store_st1.x"') })), logger as never)
      .execute('st-1', 'owner-1')

    expect(result).toMatchObject({ success: false, message: DELETE_STORE_ERROR_MESSAGE })
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('store_st1'))
  })
})
