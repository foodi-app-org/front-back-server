/** @jest-environment node */
import { isLockTimeout, withLockRetry } from './lock-retry'

const lockTimeout = () => Object.assign(new Error('canceling statement due to lock timeout'), { parent: { code: '55P03' } })

describe('H6: withLockRetry (columnas críticas)', () => {
  it('reintenta un 55P03 y termina cuando obtiene el lock', async () => {
    const fn = jest.fn().mockRejectedValueOnce(lockTimeout()).mockResolvedValueOnce('ok')

    await expect(withLockRetry(fn, 3, 1)).resolves.toBe('ok')
    expect(fn).toHaveBeenCalledTimes(2)
  })
  it('tras 3 lock timeouts LANZA (el tenant no sirve ventas con el modelo adelantado)', async () => {
    const fn = jest.fn().mockRejectedValue(lockTimeout())

    await expect(withLockRetry(fn, 3, 1)).rejects.toThrow('lock timeout')
    expect(fn).toHaveBeenCalledTimes(3)
  })
  it('otros errores no se reintentan', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('syntax error'))

    await expect(withLockRetry(fn, 3, 1)).rejects.toThrow('syntax error')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(isLockTimeout({ original: { code: '55P03' } })).toBe(true)
    expect(isLockTimeout(new Error('x'))).toBe(false)
  })
})
