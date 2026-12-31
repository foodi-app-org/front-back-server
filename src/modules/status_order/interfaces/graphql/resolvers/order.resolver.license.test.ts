/** @jest-environment node */
import type { GraphQLContext } from '@shared/types/context'

// Only the wiring of the subscription verdict into the sale use case: no database.
jest.mock('@modules/licensing/main/licensing.factory', () => ({ LicensingServices: { license: { gate: jest.fn() } } }))
jest.mock('../../../main/factories/register-sale.factory', () => ({ RegisterSaleFactory: jest.fn() }))
jest.mock('@modules/cash_management/infrastructure/validators/cash-access', () => ({
  ...jest.requireActual('@modules/cash_management/infrastructure/validators/cash-access'),
  cashEnabled: () => false
}))

import { LicensingServices } from '@modules/licensing/main/licensing.factory'

import { RegisterSaleFactory } from '../../../main/factories/register-sale.factory'
import { orderResolvers } from './order.resolver'

describe('registerSalesStore · licencia', () => {
  const context = { restaurant: 'store-1', User: { id: 'cashier-1' }, access: { idStore: 'store-1', isOwner: true, permissions: {} } } as unknown as GraphQLContext
  const execute = jest.fn(async () => ({ success: false, message: 'stub', data: null, errors: [] }))
  const run = async () => await (orderResolvers.Mutation.registerSalesStore as unknown as (...args: unknown[]) => Promise<unknown>)(
    null, { input: [], pCodeRef: 'SALE-1', tableSessionId: 'session-1' }, context)

  beforeEach(() => {
    jest.mocked(RegisterSaleFactory).mockReset().mockReturnValue({ execute } as never)
    jest.mocked(LicensingServices.license.gate).mockReset()
  })

  it('el veredicto de la licencia del comercio de la sesión llega al caso de uso', async () => {
    const gate = { newSale: 'Tu suscripción venció', openOrder: () => null, settleOrder: () => null }

    jest.mocked(LicensingServices.license.gate).mockResolvedValue(gate)
    await run()
    expect(LicensingServices.license.gate).toHaveBeenCalledWith('store-1')
    expect(RegisterSaleFactory).toHaveBeenCalledWith(expect.objectContaining({ idStore: 'store-1', license: gate }))
  })
})
