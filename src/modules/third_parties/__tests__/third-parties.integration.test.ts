/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = 'store-tp-it'
const OTHER = 'store-tp-other'
const actor = { id: 'owner-tp', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const resolvers = () => require('../interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = (store = STORE) => ({ restaurant: store, User: { id: actor.id, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) } })
const supplier = { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina S.A.S.', isSupplier: true, isCustomer: false, paymentTermDays: 30 }
const flags = { vatResponsible: true, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: true }

describe('Terceros (proveedores) — integración SQLite', () => {
  beforeAll(async () => {
    await sandbox.setup()
    const { createThirdPartiesTables } = require('../infrastructure/db/sequelize/third-parties-schema')
    const qi = sandbox.db.connect().getQueryInterface()
    await qi.createSchema?.('tenant_' + OTHER).catch(() => undefined)
    await createThirdPartiesTables(qi, 'tenant_' + OTHER)
  })
  afterAll(async () => { await sandbox.teardown() })

  it('crea un proveedor con DV calculado y perfil vigente desde hoy; el NIT repetido se rechaza', async () => {
    const created = await resolvers().Mutation.createThirdParty(null, { input: supplier, profile: flags }, context())
    expect(created).toMatchObject({ success: true, thirdParty: { dv: '4', status: 'ACTIVE', paymentTermDays: 30, currentProfile: { vatResponsible: true, validTo: null } } })
    const again = await resolvers().Mutation.createThirdParty(null, { input: { ...supplier, docNumber: '800.197.268', name: 'Otro' } }, context())
    expect(again).toMatchObject({ success: false, code: 'THIRD_PARTY_DUPLICATE' })
    expect(await resolvers().Mutation.createThirdParty(null, { input: { ...supplier, docNumber: '900373115', dv: '1' } }, context()))
      .toMatchObject({ success: false, code: 'THIRD_PARTY_DV_INVALID' })
  })

  it('el mismo documento en otro comercio no choca y no se ve desde el primero', async () => {
    expect(await resolvers().Mutation.createThirdParty(null, { input: supplier }, context(OTHER))).toMatchObject({ success: true })
    const page = await resolvers().Query.thirdParties(null, { search: 'andina' }, context())
    expect(page.total).toBe(1)
    expect(page.items[0].currentProfile.vatResponsible).toBe(true)
  })

  it('programa un perfil futuro: cierra la vigencia anterior y no admite fechas anteriores', async () => {
    const [{ id }] = (await resolvers().Query.thirdParties(null, { role: 'SUPPLIER' }, context())).items
    const scheduled = await resolvers().Mutation.scheduleThirdPartyTaxProfile(null, {
      thirdPartyId: id, input: { ...flags, simpleRegime: true, validFrom: '2099-01-01', reason: 'Pasa al régimen SIMPLE' }
    }, context())
    expect(scheduled.success).toBe(true)
    expect(scheduled.profiles.map((p: { validTo: string | null }) => p.validTo)).toEqual(['2099-01-01', null])
    // Hoy sigue vigente el perfil original.
    expect((await resolvers().Query.thirdParty(null, { id }, context())).thirdParty.currentProfile.simpleRegime).toBe(false)
    const backwards = await resolvers().Mutation.scheduleThirdPartyTaxProfile(null, {
      thirdPartyId: id, input: { ...flags, validFrom: '2098-12-31', reason: 'x' }
    }, context())
    expect(backwards).toMatchObject({ success: false, code: 'THIRD_PARTY_PROFILE_NOT_AFTER' })
  })

  it('archiva sin borrar y restaura; un tercero de otro comercio no existe aquí', async () => {
    const [{ id }] = (await resolvers().Query.thirdParties(null, {}, context())).items
    expect(await resolvers().Mutation.archiveThirdParty(null, { id }, context())).toMatchObject({ success: true, thirdParty: { status: 'ARCHIVED' } })
    expect((await resolvers().Query.thirdParties(null, {}, context())).total).toBe(0)
    expect((await resolvers().Query.thirdParties(null, { status: 'ARCHIVED' }, context())).total).toBe(1)
    expect(await resolvers().Mutation.restoreThirdParty(null, { id }, context())).toMatchObject({ success: true, thirdParty: { status: 'ACTIVE' } })
    expect(await resolvers().Query.thirdParty(null, { id }, context(OTHER))).toMatchObject({ success: false, code: 'THIRD_PARTY_NOT_FOUND' })
  })
})
