/** @jest-environment node */
import fs from 'fs'
import type { GraphQLError } from 'graphql'
import os from 'os'
import path from 'path'

import { applyAuthorization } from '../../../shared/infrastructure/authorization/authorize'
import { dataBackupsResolvers } from '../interfaces/graphql/data-backups.resolver'

let isOwner = true

jest.mock('../../../shared/infrastructure/authorization/access-resolver', () => ({
  ...jest.requireActual('../../../shared/infrastructure/authorization/access-resolver'),
  getMembership: jest.fn(async (_context: unknown, userId: string, idStore: string) => ({ idStore, userId, isOwner, permissions: { settings: ['read', 'update'] } }))
}))
jest.mock('../../device_pairing/main/device-pairing.factory', () => ({
  devicePairing: () => ({ assertAllowed: jest.fn(), notePresence: jest.fn(), rememberStore: jest.fn(), accountOf: jest.fn(async () => ({ name: 'Ana', email: 'ana@x.co' })) }), announceEmployeeEntry: jest.fn()
}))
const mockFiles = { database: '', backups: '' }

jest.mock('../../../shared/infrastructure/db/sequelize/sequelize.connect', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../../shared/infrastructure/db/sequelize/sequelize.connect'),
  __esModule: true,
  sqliteFiles: () => mockFiles.database ? mockFiles : null
}))

type Operation = (parent: unknown, args: unknown, context: unknown, info: unknown) => Promise<Record<string, unknown>>
const wrapped = applyAuthorization(dataBackupsResolvers) as unknown as { Query: Record<string, Operation>, Mutation: Record<string, Operation> }
const contextFrom = (ip: string) => ({ User: { id: 'user-1' }, restaurant: 'store-1', req: { ip, headers: {}, cookies: {} } })
const LOCAL = '127.0.0.1'
const PHONE = '192.0.2.44'
const call = async (operation: Operation, ip: string, args: unknown = {}) => await operation(null, args, contextFrom(ip), null)
const failureOf = async (work: Promise<unknown>): Promise<GraphQLError> => await work.then(() => { throw new Error('no se rechazó') }, error => error as GraphQLError)

describe('GraphQL de copias de seguridad', () => {
  let root: string
  let usb: string

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'copias-gql-'))
    usb = path.join(root, 'usb')
    fs.mkdirSync(usb); fs.mkdirSync(path.join(root, 'app_data'))
    mockFiles.database = path.join(root, 'app_data', 'database.sqlite')
    mockFiles.backups = path.join(root, 'app_data', 'backups')
  })
  beforeEach(() => { isOwner = true })
  afterAll(async () => {
    const { dataBackups } = await import('../main/data-backups.factory')

    await dataBackups()?.idle()
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('quien no es propietario no ve el estado ni cambia nada, ni en el equipo principal', async () => {
    isOwner = false
    for (const operation of [wrapped.Query.dataBackupStatus, ...Object.values(wrapped.Mutation)]) {
      expect((await failureOf(call(operation, LOCAL, { path: usb }))).extensions.code).toBe('FORBIDDEN')
    }
    expect(fs.readdirSync(usb)).toEqual([])
  })

  it('el propietario desde otro equipo de la red no puede fijar carpeta, quitarla ni copiar', async () => {
    for (const operation of Object.values(wrapped.Mutation)) {
      expect((await failureOf(call(operation, PHONE, { path: usb }))).extensions).toMatchObject({ code: 'FORBIDDEN', reason: 'NOT_MAIN_COMPUTER' })
    }
    expect(fs.readdirSync(usb)).toEqual([])
  })

  it('las rutas solo se devuelven en el equipo principal y los errores no las contienen', async () => {
    const saved = await call(wrapped.Mutation.setDataBackupFolder, LOCAL, { path: usb })

    expect(saved).toMatchObject({ supported: true, isMainComputer: true, localFolder: mockFiles.backups, external: { path: fs.realpathSync(usb), configuredBy: 'Ana', configuredAt: expect.any(Date) } })
    const { dataBackups } = await import('../main/data-backups.factory')

    await dataBackups()?.idle()
    const remote = await call(wrapped.Query.dataBackupStatus, PHONE)

    // No hay base que copiar: el fallo se informa con un texto propio, sin la ruta ni el error del sistema.
    expect(remote).toMatchObject({ isMainComputer: false, alert: 'FAILED', localFolder: null, external: { path: null }, lastError: expect.any(String) })
    expect(JSON.stringify(remote)).not.toContain(root)
    const rejected = await failureOf(call(wrapped.Mutation.setDataBackupFolder, LOCAL, { path: path.join(root, 'no-existe') }))

    expect(rejected.extensions.reason).toBe('NOT_FOUND')
    expect(rejected.message).not.toContain(root)
  })

  it('sin archivo local (base alojada) lo dice y no actúa', async () => {
    const { database } = mockFiles

    mockFiles.database = ''
    try {
      await expect(call(wrapped.Query.dataBackupStatus, LOCAL)).resolves.toMatchObject({ supported: false, alert: 'NONE' })
      expect((await failureOf(call(wrapped.Mutation.startDataBackup, LOCAL))).extensions.reason).toBe('UNSUPPORTED')
    } finally { mockFiles.database = database }
  })
})
