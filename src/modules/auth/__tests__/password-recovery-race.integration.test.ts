/** @jest-environment node */
import { createHash } from 'node:crypto'

import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * El comercio cambia, suspende o retira a un empleado mientras este recupera su cuenta por WhatsApp, contra la base real
 * (SQLite; PostgreSQL con TEST_DB=postgres): si el cambio va antes del canje, el código ya no entrega token.
 */
/** UUID: PostgreSQL los exige. */
const STORE = '7a1c0de0-0000-4000-8000-000000000001'
const OWNER = '7a1c0de0-0000-4000-8000-000000000002'
const EMPLOYEE = '7a1c0de0-0000-4000-8000-000000000003'
const OLD = '573001112222'
const NEW = '573009998888'
const sandbox = createTenantSandbox(STORE, { id: OWNER })

jest.setTimeout(180_000)

/* eslint-disable @typescript-eslint/no-require-imports */
let m: Record<string, any>
let sent: string[] = []
/** Comercios sin WhatsApp vinculado. */
let unlinked: string[] = []
let whileSending: () => Promise<void> = async () => undefined
const signal = () => {
  let fire = (): void => undefined
  const fired = new Promise<void>(resolve => { fire = resolve })

  return { fire, fired }
}
const pause = async (ms: number): Promise<void> => await new Promise(resolve => setTimeout(resolve, ms))
const start = async (userId = EMPLOYEE, phone = OLD) => {
  sent = []
  const result = await m.recovery.start({ email: `${userId}@test.local`, phone })

  expect(result.status).toBe('CODE_SENT')

  return { challenge: result.challenge as string, code: /\*(\d{6})\*/.exec(sent[0])?.[1] }
}
/** Lo que hace el comercio con el empleado. */
const change = async (values: object, transaction?: unknown): Promise<void> => { await m.employees().update(values, { where: { idUser: EMPLOYEE }, transaction }) }
/** El token entregado, si lo hubo, sirve para cambiar la contraseña. */
const canReset = async (result: { status: string, resetToken?: string }): Promise<boolean> =>
  result.status === 'VERIFIED' && await m.resets.isUsable(m.hash(result.resetToken), new Date())

beforeAll(async () => {
  // Solo la DDL de empleados: la secuencia completa del comercio no corre en PostgreSQL por migraciones ajenas previas.
  await sandbox.setup(async db => {
    await require('@modules/employees/infrastructure/db/sequelize/migrations/ddl/20261129150000-employees-and-invitations').up(db.connect().getQueryInterface(), db.tenant)
  })
  const { models, tenant } = sandbox.db
  const { WhatsappPasswordRecoveryUseCase } = require('../application/use-cases/whatsapp-password-recovery.use-case')
  const { SequelizeRecoveryDirectory } = require('../infrastructure/services/password-recovery-directory')
  const { AuthCollaborators } = require('../infrastructure/services')
  const directory = new SequelizeRecoveryDirectory(() => ({}))
  const challenges = new (require('../infrastructure/repositories/sequelize-password-recovery.repository').SequelizePasswordRecoveryRepository)()

  m = {
    models,
    challenges,
    resets: AuthCollaborators.passwordResetRepository,
    resetModel: require('../infrastructure/db/sequelize/models/sequelize-auth-security.models').SequelizePasswordResetModel,
    sha: (value: string) => createHash('sha256').update(value).digest('hex'),
    hash: require('../application/use-cases/password-reset.use-case').hashResetToken,
    employees: () => require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model').SequelizeEmployeeModel.schema(tenant),
    memberships: () => require('@modules/employees/infrastructure/db/sequelize/models/sequelize-store-membership.model').SequelizeStoreMembershipModel.schema('public'),
    recovery: new WhatsappPasswordRecoveryUseCase(AuthCollaborators.accountRepository, {
      candidates: async (input: unknown) => await directory.candidates(input),
      send: async (store: string, _phone: string, text: string) => {
        if (unlinked.includes(store)) return 'NO_SENDER'
        sent.push(text)
        await whileSending()

        return 'SENT'
      }
    }, challenges)
  }
  await models.User.schema('public').create({ id: EMPLOYEE, email: `${EMPLOYEE}@test.local`, name: 'Empleado' })
  const { eId } = await m.employees().create({ idStore: STORE, idUser: EMPLOYEE, name: 'Empleado', eEmail: `${EMPLOYEE}@test.local`, ePhone: OLD, status: 'ACTIVE', eState: 1 })

  await m.memberships().create({ userId: EMPLOYEE, idStore: STORE, eId, status: 'ACTIVE' })
})
afterAll(() => sandbox.teardown())
beforeEach(async () => {
  whileSending = async () => undefined
  unlinked = []
  await change({ ePhone: OLD, status: 'ACTIVE', eState: 1 })
})
afterEach(() => { jest.restoreAllMocks() })

it('sin cambios, el código entrega un token que sirve una sola vez', async () => {
  const input = await start()
  const results = await Promise.all([m.recovery.verify(input), m.recovery.verify(input)])

  expect(results.map(result => result.status).sort()).toEqual(['EXPIRED', 'VERIFIED'])
  expect(await canReset(results.find(result => result.status === 'VERIFIED'))).toBe(true)
})

it.each([
  ['cambia el número', { ePhone: NEW }], ['lo suspende', { status: 'SUSPENDED' }], ['lo retira', { eState: 0 }]
])('el comercio %s con el código enviado o en camino: no sirve', async (_name, values) => {
  const input = await start()

  await change(values)
  expect(await m.recovery.verify(input)).toEqual({ status: 'EXPIRED' })

  await change({ ePhone: OLD, status: 'ACTIVE', eState: 1 })
  whileSending = async () => { await change(values) }
  expect(await m.recovery.verify(await start())).toEqual({ status: 'EXPIRED' })
})

it('otro cambio en el empleado no invalida el código', async () => {
  const input = await start()

  await change({ name: 'Otro nombre' })
  expect(await canReset(await m.recovery.verify(input))).toBe(true)
})

it('el canje empieza con el cambio aún sin confirmar: lo espera y no emite', async () => {
  const input = await start()
  const written = signal()
  const changing = sandbox.db.connect().transaction(async (transaction: unknown) => {
    await change({ ePhone: NEW }, transaction)
    written.fire()
    await pause(200)
  })

  await written.fired
  expect(await m.recovery.verify(input)).toEqual({ status: 'EXPIRED' })
  await changing
})

it('el cambio llega con el número ya comprobado: espera a que termine el canje, no se cuela antes del token', async () => {
  const input = await start()
  const issuing = signal()
  const { SequelizePasswordResetRepository } = require('../infrastructure/repositories/sequelize-password-reset.repository')
  const issue = SequelizePasswordResetRepository.prototype.issue
  let changed = false
  let changedBeforeToken = false

  jest.spyOn(SequelizePasswordResetRepository.prototype, 'issue').mockImplementation(async function (this: unknown, ...args: unknown[]) {
    issuing.fire()
    for (let i = 0; i < 15 && !changed; i++) await pause(20)
    changedBeforeToken = changed

    return issue.apply(this, args)
  })
  const verifying = m.recovery.verify(input)

  await issuing.fired
  await change({ ePhone: NEW }).then(() => { changed = true })
  expect((await verifying).status).toBe('VERIFIED')
  expect(changedBeforeToken).toBe(false)
})

it('si falla la emisión del token, el código no se gasta pero el intento sí cuenta', async () => {
  const input = await start()

  jest.spyOn(m.resetModel, 'schema').mockImplementationOnce(() => { throw new Error('sin disco') })
  await expect(m.recovery.verify(input)).rejects.toThrow('sin disco')
  expect((await m.challenges.findByHash(m.sha(input.challenge))).attempts).toBe(1)
  expect(await canReset(await m.recovery.verify(input))).toBe(true)
})

describe('empleado sin comercio propio', () => {
  it('trabaja en dos comercios y el código lo envió el segundo: recupera', async () => {
    const second = '7a1c0de0-0000-4000-8000-000000000006'
    const schema = `tenant_${second}`
    const query = sandbox.db.connect().getQueryInterface()
    const { SequelizeEmployeeModel } = require('@modules/employees/infrastructure/db/sequelize/models/sequelize-employee.model')

    if (process.env.TEST_DB === 'postgres') await query.createSchema(schema)
    await require('@modules/employees/infrastructure/db/sequelize/migrations/ddl/20261129150000-employees-and-invitations').up(query, schema)
    const { eId } = await SequelizeEmployeeModel.schema(schema).create({ idStore: second, idUser: EMPLOYEE, name: 'Empleado', eEmail: `${EMPLOYEE}@test.local`, ePhone: OLD, status: 'ACTIVE', eState: 1 })

    await m.memberships().create({ userId: EMPLOYEE, idStore: second, eId, status: 'ACTIVE' })
    unlinked = [STORE]
    expect(await canReset(await m.recovery.verify(await start()))).toBe(true)
  })

  it('si al verificar falla la consulta de comercios propios, no se emite token', async () => {
    const input = await start()

    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    jest.spyOn(m.models.Store, 'schema').mockReturnValueOnce({ findOne: async () => { throw new Error('caída') } })
    expect(await m.recovery.verify(input)).toEqual({ status: 'EXPIRED' })
  })

  it('si entre tanto abre su propio comercio, el número del otro comercio ya no sirve', async () => {
    const input = await start()

    await m.models.Store.schema('public').create({ idStore: '7a1c0de0-0000-4000-8000-000000000004', id: EMPLOYEE, storeName: 'Propio', deliveryTimeMinutes: 30, emailStore: 'p@test.local', storePhone: '3000000001' })
    expect(await m.recovery.verify(input)).toEqual({ status: 'EXPIRED' })
  })
})
