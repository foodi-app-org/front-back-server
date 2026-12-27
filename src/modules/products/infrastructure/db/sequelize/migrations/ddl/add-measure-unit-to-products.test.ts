import type { QueryInterface } from 'sequelize'

import { up } from './20261226130000-add-measure-unit-to-products'

const setup = (describeTable: () => Promise<unknown>) => {
  const addColumn = jest.fn(async () => undefined)

  return { addColumn, qi: { describeTable, addColumn } as unknown as QueryInterface }
}

describe('migración measureUnit', () => {
  it('agrega la columna una sola vez', async () => {
    const missing = setup(async () => ({ pId: {} }))

    await up(missing.qi, 'tenant')
    expect(missing.addColumn).toHaveBeenCalledTimes(1)
    const present = setup(async () => ({ pId: {}, measureUnit: {} }))

    await up(present.qi, 'tenant')
    expect(present.addColumn).not.toHaveBeenCalled()
  })

  it('sin tabla no hace nada; cualquier otro fallo se propaga para que no quede aplicada', async () => {
    const absent = setup(async () => { throw new Error('No description found for "product_models" table') })

    await expect(up(absent.qi, 'tenant')).resolves.toBeUndefined()
    expect(absent.addColumn).not.toHaveBeenCalled()
    await expect(up(setup(async () => { throw new Error('SQLITE_BUSY: database is locked') }).qi, 'tenant')).rejects.toThrow('SQLITE_BUSY')
  })
})
