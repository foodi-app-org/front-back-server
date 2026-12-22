/** @jest-environment node */
const security = { get: jest.fn() }
const users = { findByPk: jest.fn() }

jest.mock('../repositories/sequelize-user-security.repository', () => ({ SequelizeUserSecurityRepository: jest.fn(() => security) }))
jest.mock('../../../user/infrastructure/db/sequelize/models/sequelize-user.model', () => ({ SequelizeUserModel: { schema: jest.fn(() => users) } }))

import {
 currentAuthVersion, forgetAuthVersion, tokenAuthVersion
} from './auth-version.service'

describe('currentAuthVersion', () => {
  beforeEach(() => { security.get.mockReset(); users.findByPk.mockReset(); forgetAuthVersion('u-1') })

  it('un usuario inexistente nunca coincide con un token (versión 0 incluida)', async () => {
    security.get.mockResolvedValue({ authVersion: 0 })
    users.findByPk.mockResolvedValue(null)
    const version = await currentAuthVersion('u-1')

    expect(version).not.toBe(tokenAuthVersion({ av: 0 }))
    expect(version).not.toBe(tokenAuthVersion({}))
    expect(users.findByPk).toHaveBeenCalledWith('u-1', { attributes: ['id'] })
  })

  it('un usuario existente sin cambios de seguridad conserva la versión 0', async () => {
    security.get.mockResolvedValue({ authVersion: 0 })
    users.findByPk.mockResolvedValue({ id: 'u-1' })
    expect(await currentAuthVersion('u-1')).toBe(0)
  })

  it('con versión mayor que 0 no consulta usuarios', async () => {
    security.get.mockResolvedValue({ authVersion: 3 })
    expect(await currentAuthVersion('u-1')).toBe(3)
    expect(users.findByPk).not.toHaveBeenCalled()
  })
})
