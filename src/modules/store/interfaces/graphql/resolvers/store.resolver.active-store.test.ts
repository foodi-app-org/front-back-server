/** @jest-environment node */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Readable } from 'stream'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-banner-'))
const dataDir = path.join(root, 'data')

fs.mkdirSync(dataDir)
process.env.PATH_EXTERNAL_OS = path.relative(os.homedir(), dataDir)

const getMembership = jest.fn()
const findPublic = jest.fn()
const store = { findById: jest.fn(), update: jest.fn() }
const upsertGoal = jest.fn()

jest.mock('../../../../../shared/infrastructure/authorization/access-resolver', () => ({
  getMembership: (...args: unknown[]) => getMembership(...args),
  isValidStoreId: (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,36}$/.test(value)
}))
jest.mock('../../../infrastructure/services', () => ({ StoreServicesPublic: { findById: { execute: findPublic } } }))
jest.mock('../../../../merchant_legal/infrastructure/services', () => ({ MerchantLegalServices: {} }))
jest.mock('../../../main/factories/store-services.factory', () => ({
  StoreServicesTenantFactory: () => {
    const { RegisterBannerUseCase } = jest.requireActual('../../../application/use-cases/register-banner-store.usecase')
    const { RegisterLogoUseCase } = jest.requireActual('../../../application/use-cases/register-logo-store.usecase')
    const { DeleteLogoUseCase } = jest.requireActual('../../../application/use-cases/delete-logo-store.usecase')
    const { DeleteBannerUseCase } = jest.requireActual('../../../application/use-cases/delete-banner.usecase')

    return {
      registerBanner: new RegisterBannerUseCase(store), deleteOneBanner: new DeleteBannerUseCase(store),
      upsertGoal: { execute: upsertGoal }, registerLogo: new RegisterLogoUseCase(store), deleteALogoStore: new DeleteLogoUseCase(store)
    }
  }
}))

import { storeResolvers } from './store.resolver'

type AnyResolver = (...args: unknown[]) => Promise<any>
const mutation = storeResolvers.Mutation as unknown as Record<string, AnyResolver>
const query = storeResolvers.Query as unknown as Record<string, AnyResolver>
const context = { User: { id: 'owner-1' }, restaurant: 'store-a' }
const upload = (filename: string, mimetype = 'image/png') => Promise.resolve({ filename, mimetype, createReadStream: () => Readable.from(['data']) })

describe('store: solo el comercio activo', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    store.findById.mockResolvedValue({ idStore: 'store-a', banner: null })
    store.update.mockResolvedValue({ idStore: 'store-a' })
  })
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

  it.each([
    ['registerBanner', { input: { idStore: 'store-b', bnImage: upload('a.png') } }],
    ['deleteOneBanner', { idStore: 'store-b' }],
    ['registerLogo', { idStore: 'store-b', logo: upload('a.png') }],
    ['deleteALogoStore', { idStore: 'store-b' }],
    ['upsertGoal', { input: { idStore: 'store-b', dailyGoal: 1 } }]
  ])('%s rechaza el id de otro comercio sin tocar nada', async (name, args) => {
    expect(await mutation[name]({}, args, context)).toMatchObject({ success: false })
    for (const call of [store.update, upsertGoal]) expect(call).not.toHaveBeenCalled()
    expect(fs.readdirSync(dataDir)).toEqual([])
  })

  it('un idStore con ruta no escribe fuera de la carpeta', async () => {
    const result = await mutation.registerBanner({}, { input: { idStore: '../escape', bnImage: upload('x.bat') } }, context)

    expect(result).toMatchObject({ success: false })
    expect(fs.readdirSync(root)).toEqual(['data'])
    expect(fs.readdirSync(dataDir)).toEqual([])
  })

  it('la extensión sale del tipo de imagen, no del nombre; un archivo que no es imagen se rechaza', async () => {
    expect(await mutation.registerBanner({}, { input: { bnImage: upload('x.bat', 'application/x-bat') } }, context)).toMatchObject({ success: false })
    expect(await mutation.registerBanner({}, { input: { idStore: 'store-a', bnImage: upload('../x.bat') } }, context)).toEqual({ success: true, message: 'El banner ha cambiado' })
    const [file] = fs.readdirSync(dataDir)

    expect(file).toMatch(/^store-a-\d+-[0-9a-f]{8}\.png$/)
    expect(store.update).toHaveBeenCalledWith('store-a', { banner: file })
    store.findById.mockResolvedValue({ idStore: 'store-a', banner: file })
    expect(await mutation.deleteOneBanner({}, {}, context)).toMatchObject({ success: true })
    expect(fs.readdirSync(dataDir)).toEqual([])
  })

  it('logo: rechaza SVG, reemplaza el anterior y al borrar no sale de la carpeta', async () => {
    expect(await mutation.registerLogo({}, { logo: upload('logo.svg', 'image/svg+xml') }, context)).toMatchObject({ success: false })
    expect(fs.readdirSync(dataDir)).toEqual([])

    fs.writeFileSync(path.join(dataDir, 'store_store-a.png'), 'anterior')
    store.findById.mockResolvedValue({ idStore: 'store-a', Image: 'store_store-a.png' })
    expect(await mutation.registerLogo({}, { logo: upload('logo.svg', 'image/png') }, context)).toMatchObject({ success: true })
    expect(fs.readdirSync(dataDir)).toEqual([expect.stringMatching(/^store_store-a-\d+-[0-9a-f]{8}\.png$/)])

    fs.writeFileSync(path.join(root, 'ajeno.txt'), 'x')
    store.findById.mockResolvedValue({ idStore: 'store-a', Image: '../ajeno.txt' })
    await mutation.deleteALogoStore({}, {}, context)
    expect(fs.existsSync(path.join(root, 'ajeno.txt'))).toBe(true)
    fs.rmSync(path.join(root, 'ajeno.txt'))
    for (const file of fs.readdirSync(dataDir)) fs.rmSync(path.join(dataDir, file))
  })

  it('borrar el banner nunca borra un archivo que no es un banner del comercio', async () => {
    fs.writeFileSync(path.join(dataDir, 'database.sqlite'), 'x')
    store.findById.mockResolvedValue({ idStore: 'store-a', banner: 'database.sqlite' })
    await mutation.deleteOneBanner({}, {}, context)
    expect(fs.existsSync(path.join(dataDir, 'database.sqlite'))).toBe(true)
  })

  it('getStore solo responde a los miembros del comercio', async () => {
    getMembership.mockResolvedValue(null)
    expect(await query.getStore({}, { id: 'store-b' }, context)).toBeNull()
    expect(await query.getStore({}, { id: 'store-b' }, { restaurant: 'store-b' })).toBeNull()
    expect(findPublic).not.toHaveBeenCalled()
    getMembership.mockResolvedValue({ idStore: 'store-a' }); findPublic.mockResolvedValue({ idStore: 'store-a' })
    expect(await query.getStore({}, {}, context)).toEqual({ idStore: 'store-a' })
  })
})
