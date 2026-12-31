/** @jest-environment node */
import bcrypt from 'bcryptjs'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Seguridad de la propia cuenta contra SQLite real: propietario creado con Google (sin contraseña) y empleado. */
const OWNER = 'account-owner'
const EMPLOYEE = 'account-employee'
const PASSWORD = 'Clave-actual-1'
const sandbox = createTenantSandbox('account-store', { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let m: Record<string, any>
const google = (userId: string, action: string, resource = '') => ({ proof: m.proofs.issue({ userId, action, resource, storeId: null }).proof })
const code = async (work: Promise<unknown>): Promise<string> => await work.then(() => 'OK', (error: { code?: string }) => error.code ?? String(error))

beforeAll(async () => {
  await sandbox.setup()
  const { models } = sandbox.db
  const { AuthServices, AuthCollaborators } = require('../infrastructure/services')

  m = {
    users: () => models.User.schema('public'), auth: AuthServices, security: AuthCollaborators.userSecurityRepository, account: AuthServices.accountSecurity,
    proofs: require('../infrastructure/services/identity-proof.service').identityProofs,
    locks: require('../infrastructure/services/access-locks')
  }
  // Como la deja el alta con Google: un hash aleatorio que nadie conoce y sin fecha de contraseña.
  await m.users().update({ password: await bcrypt.hash('aleatoria-de-google', 4) }, { where: { id: OWNER } })
  await m.users().create({ id: EMPLOYEE, email: `${EMPLOYEE}@test.local`, name: 'Empleado', password: await bcrypt.hash(PASSWORD, 4) })
  await m.security.markPasswordSet(EMPLOYEE, new Date())
})
afterAll(() => sandbox.teardown())

it('la cuenta creada con Google aparece sin contraseña', async () => {
  expect(await m.account.view(OWNER)).toEqual({ email: `${OWNER}@test.local`, hasPassword: false })
})

it('una falla del sistema no se presenta como contraseña errada', async () => {
  const login = jest.spyOn(m.auth.loginUser, 'execute').mockRejectedValueOnce(new Error('SQLITE_BUSY'))

  expect(await code(m.account.issuePasswordToken(EMPLOYEE, { password: PASSWORD }, null))).toBe('UNAVAILABLE')
  login.mockRestore()
})

it('sin confirmar, o con una prueba ajena o de otra acción, no hay token', async () => {
  for (const confirmation of [google(EMPLOYEE, 'PASSWORD'), google(OWNER, 'APPROVE_CORRECTION'), {}, { proof: 'x' }]) {
    expect(await code(m.account.issuePasswordToken(OWNER, confirmation, null))).toBe('NOT_CONFIRMED')
  }
})

it('la cuenta de Google crea su contraseña y con ella ya puede entrar', async () => {
  for (const attempt of ['aleatoria-de-google', 'Clave-nueva-1']) await expect(m.auth.loginUser.execute(`${OWNER}@test.local`, attempt)).rejects.toThrow('Invalid credentials')
  const accepted = async () => await Promise.all(['APPROVE_CORRECTION', 'PASSWORD'].map(async action => await m.account.acceptsGoogle(OWNER, action)))

  expect(await accepted()).toEqual([true, true])
  const { resetToken } = await m.account.issuePasswordToken(OWNER, google(OWNER, 'PASSWORD'), null)

  expect(await m.auth.resetPassword.execute({ token: resetToken, password: 'Clave-nueva-1' })).toMatchObject({ userId: OWNER })
  expect((await m.auth.loginUser.execute(`${OWNER}@test.local`, 'Clave-nueva-1')).user.id).toBe(OWNER)
  expect((await m.account.view(OWNER)).hasPassword).toBe(true)
  // Con contraseña, Google ya solo sirve para recuperarla.
  expect(await accepted()).toEqual([false, true])
  await expect(m.auth.resetPassword.execute({ token: resetToken, password: 'Otra-clave-22' })).rejects.toThrow()
})

it('confirma con la contraseña actual y bloquea los intentos repetidos', async () => {
  expect((await m.account.issuePasswordToken(EMPLOYEE, { password: PASSWORD }, null)).resetToken).toHaveLength(43)
  const seen: string[] = []

  for (let i = 0; i <= m.locks.LOGIN_EMAIL_LIMIT.limit; i++) seen.push(await code(m.account.issuePasswordToken(EMPLOYEE, { password: 'mala' }, null)))
  expect(seen[0]).toBe('NOT_CONFIRMED')
  expect(seen.at(-1)).toBe('LOCKED')
  expect(await code(m.account.issuePasswordToken(EMPLOYEE, { password: PASSWORD }, null))).toBe('LOCKED')
  expect(await code(m.account.issuePasswordToken(EMPLOYEE, google(EMPLOYEE, 'PASSWORD'), null))).toBe('OK')
})

it('acertar la contraseña devuelve el cupo de intentos', async () => {
  const attempt = async (password: string) => await code(m.account.issuePasswordToken(EMPLOYEE, { password }, null))

  await m.locks.clearLoginAttempts(`${EMPLOYEE}@test.local`)
  for (let i = 1; i < m.locks.LOGIN_EMAIL_LIMIT.limit; i++) expect(await attempt('mala')).toBe('NOT_CONFIRMED')
  expect(await attempt(PASSWORD)).toBe('OK')
  expect(await attempt('mala')).toBe('NOT_CONFIRMED')
})

it('solo Google prueba el correo: la contraseña actual no lo marca como verificado', async () => {
  const verifiedAfter = async (confirmation: object) => {
    const { resetToken } = await m.account.issuePasswordToken(EMPLOYEE, confirmation, null)

    await m.auth.resetPassword.execute({ token: resetToken, password: PASSWORD })

    return (await m.security.get(EMPLOYEE)).emailVerifiedAt
  }

  expect(await verifiedAfter({ password: PASSWORD })).toBeNull()
  expect(await verifiedAfter(google(EMPLOYEE, 'PASSWORD'))).toBeTruthy()
})
