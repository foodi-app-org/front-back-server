import { memoPerRequest } from '../request-memo'

describe('memoPerRequest', () => {
  it('lee una vez por petición aunque se pida desde muchas filas a la vez', async () => {
    const context = {}
    const load = jest.fn(async () => ({ name: 'CONCLUIDA' }))
    const rows = await Promise.all(Array.from({ length: 50 }, () => memoPerRequest(context, 'status', 's1', load)))

    expect(load).toHaveBeenCalledTimes(1)
    expect(new Set(rows).size).toBe(1)
  })

  it('no comparte nada entre peticiones ni entre claves o espacios de nombres', async () => {
    const load = jest.fn(async () => 1)
    const first = {}

    await memoPerRequest(first, 'status', 's1', load)
    await memoPerRequest({}, 'status', 's1', load)
    await memoPerRequest(first, 'status', 's2', load)
    await memoPerRequest(first, 'user', 's1', load)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('no conserva una lectura fallida', async () => {
    const context = {}
    const load = jest.fn().mockRejectedValueOnce(new Error('temporal')).mockResolvedValueOnce('ok')

    await expect(memoPerRequest(context, 'status', 's1', load)).rejects.toThrow('temporal')
    await expect(memoPerRequest(context, 'status', 's1', load)).resolves.toBe('ok')
    expect(load).toHaveBeenCalledTimes(2)
  })
})
