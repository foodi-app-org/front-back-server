/** @jest-environment node */
import { LoginUserUseCase } from './login-user.use-case'

describe('LoginUserUseCase', () => {
  const row = { id: 'user-1', name: 'Ana', email: 'ana@test.local', password: 'h:secret' }

  // Mimics a Sequelize instance: columns are prototype getters (not own
  // properties, so a spread loses them) plus get({ plain: true }).
  class FakeInstance {
    dataValues = row

    get id () { return row.id }

    get email () { return row.email }

    get name () { return row.name }

    get password () { return row.password }

    get (_options: { plain: true }) { return { ...row } }
  }
  const sequelizeInstance = new FakeInstance()
  const useCase = (user: unknown) => new LoginUserUseCase(
    { findByEmail: async () => user } as never,
    { generate: () => 'token' } as never,
    { compare: async (value: string, hash: string) => hash === `h:${value}` } as never
  )

  it('devuelve el id del usuario aunque el repositorio entregue una instancia de Sequelize', async () => {
    const result = await useCase(sequelizeInstance).execute('ana@test.local', 'secret')

    expect(result.user).toMatchObject({ id: 'user-1', email: 'ana@test.local' })
    expect(result.user).not.toHaveProperty('password')
  })

  it('rechaza una contraseña incorrecta', async () => {
    await expect(useCase(sequelizeInstance).execute('ana@test.local', 'otra')).rejects.toThrow('Invalid credentials')
  })
})
