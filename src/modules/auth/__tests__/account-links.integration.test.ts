/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Cuentas vinculadas (misma persona): vincular con prueba fresca, listar
 * comercios, cambiar de cuenta y anular el vínculo al cambiar la contraseña.
 */
const STORE_OWN = 'link-store-own'
const OWNER = 'link-owner' // dueño de STORE_OWN
const sandbox = createTenantSandbox(STORE_OWN, { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let models: any
let AccountLinkService: any
let AccountLinkError: any
let security: any
let accounts: any
let controller: any
let tokenService: any
const audit: Array<{ type: string, userId?: string | null }> = []
const notices: string[] = []

const EMPLOYEE = 'link-employee' // cuenta usada como empleado, sin comercio propio
const STRANGER = 'link-stranger'

const service = (overrides: Record<string, unknown> = {}) => new AccountLinkService({
  accounts,
  identities: { findBySubject: async () => null, link: async (x: unknown) => x },
  security,
  verifier: { verify: async (token: string) => ({ subject: `sub-${token}`, email: token === 'google-owner' ? `${OWNER}@test.local` : 'nadie@test.local', name: 'x' }) },
  verifyPassword: async (email: string, password: string) => {
    if (email === `${OWNER}@test.local` && password === 'clave-dueno-123') return { id: OWNER }
    throw new Error('bad')
  },
  listStores: require('@shared/infrastructure/authorization/access-resolver').listUserStores,
  audit: { record: async (event: { type: string, userId?: string | null }) => { audit.push(event) } },
  notify: async (account: { email: string }) => { notices.push(account.email) },
  ...overrides
})

const mockRes = () => {
  const res: any = { statusCode: 0, body: null, cookies: [] as unknown[] }
  res.status = (code: number) => { res.statusCode = code; return res }
  res.json = (body: unknown) => { res.body = body; return res }
  res.cookie = (...args: unknown[]) => { res.cookies.push(args); return res }
  res.clearCookie = () => res
  return res
}
const bearer = (sub: string, extra: Record<string, unknown> = {}) => ({
  authorization: `Bearer ${tokenService.generate({ sub, email: `${sub}@test.local`, name: sub, av: 0, ...extra })}`
})

beforeAll(async () => {
  await sandbox.setup()
  models = sandbox.db.models
  for (const id of [EMPLOYEE, STRANGER]) {
    await models.User.schema('public').create({ id, email: `${id}@test.local`, name: id })
  }
  ;({ AccountLinkService, AccountLinkError } = require('@modules/auth/application/use-cases/account-link.use-case'))
  const { SequelizeUserSecurityRepository } = require('@modules/auth/infrastructure/repositories/sequelize-user-security.repository')
  const { SequelizeAccountRepository } = require('@modules/auth/infrastructure/repositories/sequelize-account.repository')
  security = new SequelizeUserSecurityRepository()
  accounts = new SequelizeAccountRepository()
  const { AuthController } = require('@modules/auth/interfaces/res/controllers/auth.controller')
  controller = new AuthController()
  tokenService = require('@modules/auth/infrastructure/services').AuthCollaborators.tokenService
})

afterAll(() => sandbox.teardown())

describe('Vincular cuentas', () => {
  it('con la contraseña de la otra cuenta: el empleado ve los comercios de su cuenta propietaria', async () => {
    const linked = await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    expect(linked).toMatchObject({ userId: OWNER, stores: [expect.objectContaining({ idStore: STORE_OWN, isOwner: true })] })

    const list = await service().list(EMPLOYEE)
    expect(list.map((a: { userId: string }) => a.userId)).toEqual([OWNER])
    // Simétrico: desde la cuenta propietaria también se ve la de empleado.
    expect((await service().list(OWNER)).map((a: { userId: string }) => a.userId)).toEqual([EMPLOYEE])
    expect(notices).toContain(`${OWNER}@test.local`)
    expect(audit.some(e => e.type === 'ACCOUNT_LINKED' && e.userId === OWNER)).toBe(true)
  })

  it('sin prueba válida no se vincula: contraseña errónea, Google de una cuenta inexistente o la misma cuenta', async () => {
    await expect(service().linkWithPassword(STRANGER, `${OWNER}@test.local`, 'mala')).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
    await expect(service().linkWithGoogle(STRANGER, 'google-nadie')).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' })
    await expect(service().linkWithGoogle(OWNER, 'google-owner')).rejects.toMatchObject({ code: 'SAME_ACCOUNT' })
    expect(await service().list(STRANGER)).toEqual([])
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toBeInstanceOf(AccountLinkError)
  })

  it('cambiar la contraseña (auth version) de cualquiera de las dos anula el vínculo', async () => {
    await service().linkWithGoogle(STRANGER, 'google-owner')
    await expect(service().assertLinked(STRANGER, OWNER)).resolves.toMatchObject({ id: OWNER })

    await security.bumpAuthVersion(OWNER)
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
    await expect(service().assertLinked(EMPLOYEE, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
    expect(await service().list(OWNER)).toEqual([])

    // Volver a vincular renueva la prueba.
    await service().linkWithPassword(EMPLOYEE, `${OWNER}@test.local`, 'clave-dueno-123')
    await expect(service().assertLinked(EMPLOYEE, OWNER)).resolves.toMatchObject({ id: OWNER })
  })

  it('desvincular corta el acceso de inmediato', async () => {
    await service().linkWithGoogle(STRANGER, 'google-owner')
    expect(await service().unlink(STRANGER, OWNER)).toBe(true)
    await expect(service().assertLinked(STRANGER, OWNER)).rejects.toMatchObject({ code: 'NOT_LINKED' })
  })
})

describe('Endpoints de cambio de cuenta', () => {
  const { forgetAuthVersion } = require('@modules/auth/infrastructure/services/auth-version.service')
  const versionOf = async (id: string) => (await security.get(id)).authVersion

  it('sin sesión, con sesión temporal o con token viejo se rechaza', async () => {
    let res = mockRes()
    await controller.switchAccount({ headers: {}, body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(401)

    res = mockRes()
    await controller.switchAccount({ headers: bearer(EMPLOYEE, { sid: 'temp-1' }), body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(403)

    await security.bumpAuthVersion(STRANGER)
    forgetAuthVersion(STRANGER)
    res = mockRes()
    await controller.listLinks({ headers: bearer(STRANGER, { av: 0 }) }, res)
    expect(res.statusCode).toBe(401)
  })

  it('una cuenta no vinculada no puede cambiar a otra', async () => {
    forgetAuthVersion(STRANGER)
    const res = mockRes()
    await controller.switchAccount({ headers: bearer(STRANGER, { av: await versionOf(STRANGER) }), body: { userId: OWNER } }, res)
    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({ code: 'NOT_LINKED' })
  })

  it('vinculada: cambia a la cuenta propietaria con su propio token y su comercio', async () => {
    forgetAuthVersion(EMPLOYEE); forgetAuthVersion(OWNER)
    const res = mockRes()
    await controller.switchAccount({
      headers: bearer(EMPLOYEE, { av: await versionOf(EMPLOYEE) }), body: { userId: OWNER, idStore: STORE_OWN }, cookies: {}, ip: '127.0.0.1'
    }, res)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.user.id).toBe(OWNER)
    expect(res.body.data.store?.idStore).toBe(STORE_OWN)
    expect(tokenService.verify(res.body.data.token).sub).toBe(OWNER)
    expect(res.body.data.user.password).toBeUndefined()
  })
})
