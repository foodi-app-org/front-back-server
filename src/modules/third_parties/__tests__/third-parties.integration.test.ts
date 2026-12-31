/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

const STORE = '11000000-0000-4000-8000-000000000011'
const OTHER = '11000000-0000-4000-8000-000000000012'
const actor = { id: '21000000-0000-4000-8000-000000000011', storeId: STORE }
const sandbox = createTenantSandbox(STORE, actor)

jest.setTimeout(120_000)

const resolvers = () => require('../interfaces/graphql/resolvers/third-parties.resolver').thirdPartiesResolvers
const context = (store = STORE) => ({ restaurant: store, User: { id: actor.id, restaurant: { idStore: store } }, pubsub: { publish: jest.fn(async () => undefined) } })
const supplier = { kind: 'JURIDICA', docType: 'NIT', docNumber: '800197268', name: 'Distribuidora Andina S.A.S.', isSupplier: true, isCustomer: false, paymentTermDays: 30 }
const NEXT_YEAR = new Date().getFullYear() + 1
const flags = { vatResponsible: true, incResponsible: false, largeTaxpayer: false, selfWithholder: false, simpleRegime: false, invoicingObligation: true }

describe('Terceros (proveedores) — integración', () => {
  beforeAll(async () => {
    const { createThirdPartiesTables } = require('../infrastructure/db/sequelize/third-parties-schema')

    // PostgreSQL trunca los índices de la migración de dispositivos de tenants UUID. Aislamos la DDL real de terceros.
    await sandbox.setup(process.env.TEST_DB === 'postgres' ? async db => {
      await createThirdPartiesTables(db.connect().getQueryInterface(), db.tenant)
    } : undefined)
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
      thirdPartyId: id, input: { ...flags, simpleRegime: true, validFrom: `${NEXT_YEAR}-06-01`, reason: 'Pasa al régimen SIMPLE' }
    }, context())

    expect(scheduled.success).toBe(true)
    expect(scheduled.profiles.map((p: { validTo: string | null }) => p.validTo)).toEqual([`${NEXT_YEAR}-06-01`, null])
    // Hoy sigue vigente el perfil original.
    expect((await resolvers().Query.thirdParty(null, { id }, context())).thirdParty.currentProfile.simpleRegime).toBe(false)
    const backwards = await resolvers().Mutation.scheduleThirdPartyTaxProfile(null, {
      thirdPartyId: id, input: { ...flags, validFrom: `${NEXT_YEAR}-05-31`, reason: 'x' }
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

  const search = (filter: Record<string, unknown>) => resolvers().Query.thirdParties(null, { role: 'SUPPLIER', ...filter }, context())

  it('busca por razón social, nombre comercial y documento formateado con o sin DV; respeta ñ y comodines literales', async () => {
    const input = { ...supplier, docNumber: '900373115', name: 'Compañía GÓMEZ', tradeName: 'D\'Ávila Café 100%_x' }
    const { thirdParty } = await resolvers().Mutation.createThirdParty(null, { input }, context())

    for (const term of ['  gomez ', 'COMPAÑÍA', 'd\'avila   cafe', '100%_', '900.373 115', '900.373.115-3', '0373']) {
      expect(await search({ search: term })).toMatchObject({ total: 1, items: [{ id: thirdParty.id }] })
    }
    for (const term of ['compania', '900.373.115-4', '100_x', 'D%vila', '\\']) {
      expect(await search({ search: term })).toMatchObject({ success: true, total: 0, items: [] })
    }
    const duplicate = await resolvers().Mutation.updateThirdParty(null, { id: thirdParty.id, input: supplier }, context())

    expect(duplicate).toMatchObject({ success: false, code: 'THIRD_PARTY_DUPLICATE' })
  })

  it('combina filtros, cuenta por estado y pagina sobre el perfil vigente, sin atribuir IVA cuando no hay vigencia', async () => {
    const add = async (docNumber: string, profile: object, paymentTermDays = 0, isSupplier = true) => {
      const input = { ...supplier, name: 'Grupo Palma', docNumber, paymentTermDays, isSupplier, isCustomer: !isSupplier }
      const created = await resolvers().Mutation.createThirdParty(null, { input, profile }, context())

      expect(created.success).toBe(true)

      return created.thirdParty.id as string
    }
    const first = await add('901', flags)
    const second = await add('902', flags)
    const credit = await add('903', { ...flags, vatResponsible: false, selfWithholder: true }, 60)
    const future = await add('904', { ...flags, vatResponsible: false, validFrom: `${NEXT_YEAR}-06-01` })

    await add('905', flags, 0, false)
    const archived = await add('906', flags)

    await resolvers().Mutation.archiveThirdParty(null, { id: archived }, context())
    await resolvers().Mutation.scheduleThirdPartyTaxProfile(null, {
      thirdPartyId: first, input: { ...flags, simpleRegime: true, validFrom: `${NEXT_YEAR}-06-01`, reason: 'Cambio futuro' }
    }, context())
    const filter = { search: 'palma', paymentTerm: 'CASH', taxFlag: 'vatResponsible', sortBy: 'displayName', limit: 1 }
    const ids = [first, second].sort()

    for (const offset of [0, 1]) {
      expect(await search({ ...filter, offset })).toMatchObject({
        total: 2, activeTotal: 2, archivedTotal: 1,
        items: [{ id: ids[offset], currentProfile: { vatResponsible: true, simpleRegime: false } }]
      })
    }
    expect(await search({ ...filter, offset: 2 })).toMatchObject({ total: 2, activeTotal: 2, archivedTotal: 1, items: [] })
    expect(await search({ ...filter, status: 'ARCHIVED' })).toMatchObject({ total: 1, activeTotal: 2, archivedTotal: 1, items: [{ id: archived }] })
    expect(await search({ ...filter, taxFlag: 'simpleRegime' })).toMatchObject({ total: 0, archivedTotal: 0 })
    expect(await search({ ...filter, paymentTerm: 'CREDIT', taxFlag: 'selfWithholder' })).toMatchObject({ items: [{ id: credit }] })
    expect(await search({ search: 'palma', taxFlag: 'notVatResponsible' })).toMatchObject({ total: 1, items: [{ id: credit }] })
    expect(await search({ search: '904' })).toMatchObject({ total: 1, items: [{ id: future, currentProfile: null }] })
    expect(await search({ search: 'palma', sortBy: 'paymentTermDays', sortDirection: 'DESC', limit: 1 })).toMatchObject({ total: 4, items: [{ id: credit }] })
    expect(await search({ search: 'palma', sortBy: 'docNumber', sortDirection: 'DESC', limit: 1 })).toMatchObject({ items: [{ id: future }] })
  })

  it('no mezcla perfiles de otro comercio, incluso en el mismo esquema', async () => {
    const input = { ...supplier, name: 'Aislamiento fiscal', docNumber: '907' }
    const { thirdParty } = await resolvers().Mutation.createThirdParty(null, { input, profile: flags }, context())

    await sandbox.db.models.ThirdPartyTaxProfile.schema(sandbox.db.tenant)
      .update({ idStore: OTHER }, { where: { thirdPartyId: thirdParty.id } })
    expect(await resolvers().Query.thirdPartyTaxProfiles(null, { thirdPartyId: thirdParty.id }, context())).toMatchObject({ profiles: [] })
    expect(await search({ search: 'aislamiento' })).toMatchObject({ total: 1, items: [{ currentProfile: null }] })
    expect(await search({ search: 'aislamiento', taxFlag: 'vatResponsible' })).toMatchObject({ total: 0, items: [] })
  })

  it('rechaza filtros desconocidos antes de construir la consulta', async () => {
    for (const filter of [
      { role: 'ALL' }, { status: 'DELETED' }, { paymentTerm: 'INVALID' }, { taxFlag: 'actorId' },
      { sortBy: 'createdBy' }, { sortDirection: 'ASC NULLS FIRST' }, { search: 'a'.repeat(201) }, { search: 'a\u0000b' }
    ]) {
      expect(await search(filter)).toMatchObject({ success: false, code: 'THIRD_PARTY_FILTER_INVALID', total: 0, activeTotal: 0, archivedTotal: 0, items: [] })
    }
  })
})
