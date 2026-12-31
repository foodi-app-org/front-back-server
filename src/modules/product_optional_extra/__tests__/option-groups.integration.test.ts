/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/** Grupos de opciones y sus opciones contra un comercio SQLite real: crear, editar, eliminar, restaurar y lo que no debe pasar. */
const STORE = 'option-groups-it'
const PIZZA = '11111111-1111-4111-8111-111111111111'
const BURGER = '22222222-2222-4222-8222-222222222222'
const TENANT_ID = '33333333-3333-4333-8333-333333333333'
const sandbox = createTenantSandbox(TENANT_ID, { id: 'owner-1' })

jest.setTimeout(120_000)

type Answer = { success: boolean, message: string }

describe(`Grupos de opciones (${STORE}) — integración SQLite`, () => {
  let groups: { Query: Record<string, (...args: unknown[]) => Promise<Array<Record<string, unknown>>>>, Mutation: Record<string, (...args: unknown[]) => Promise<Answer>> }
  let options: typeof groups
  const context = { restaurant: TENANT_ID, User: { id: 'owner-1', restaurant: { idStore: TENANT_ID } } }
  const table = (name: string) => `"${sandbox.db.tenant}.${name}"`
  const query = async <T = Record<string, unknown>>(sql: string, replacements: Record<string, unknown> = {}): Promise<T[]> =>
    (await sandbox.db.connect().query(sql, { replacements }))[0] as T[]
  const save = async (input: Record<string, unknown> = {}) => await groups.Mutation.updateExtProductOptional({}, { input: { pId: PIZZA, code: 'SALSAS', OptionalProName: 'Salsas', numbersOptionalOnly: 2, numbersOptionalMin: 1, ...input } }, context)
  const remove = async (state?: number, code = 'SALSAS') => await groups.Mutation.DeleteExtProductFoodsOptional({}, { opExPid: code, state }, context)
  const list = async (deleted?: boolean, pId = PIZZA) => await groups.Query.ExtProductFoodsOptionalAll({}, { pId, deleted }, context)
  const rows = async () => await query(`SELECT "pId","code","OptionalProName","numbersOptionalOnly","numbersOptionalMin","required","state" FROM ${table('products_optional_extras')} ORDER BY "code","pId"`)
  const saved = { pId: PIZZA, code: 'SALSAS', OptionalProName: 'Salsas', numbersOptionalOnly: 2, numbersOptionalMin: 1, required: 1, state: 1 }
  const addOption = async (OptionalSubProName: string, exCode: string) => await options.Mutation.updateExtProductSubOptional({}, { input: { pId: PIZZA, exCodeOptionExtra: 'SALSAS', exCode, OptionalSubProName } }, context)
  const removeOption = async (state?: number, opSubExPid = 'ajo') => await options.Mutation.DeleteExtFoodSubsOptional({}, { opSubExPid, state }, context)
  const rename = async (OptionalSubProName: string, opSubExPid = 'ajo') => await options.Mutation.editExtFoodSubsOptional({}, { opSubExPid, OptionalSubProName }, context)
  const optionRows = async () => (await query<{ exCode: string, OptionalSubProName: string, state: number }>(`SELECT "exCode","OptionalSubProName","state" FROM ${table('products_sub_optional_extras')} ORDER BY "exCode"`))
    .map(row => `${row.exCode} ${row.OptionalSubProName} ${row.state}`)

  beforeAll(async () => {
    await sandbox.setup()
    ;({ productOptionalExtraResolvers: groups } = await import('../interfaces/graphql/resolvers/product_optional_extra.resolver') as unknown as { productOptionalExtraResolvers: typeof groups })
    ;({ productSubOptionalExtraResolvers: options } = await import('../../product_sub_optional_extra/interfaces/graphql/resolvers/product_optional_extra.resolver') as unknown as { productSubOptionalExtraResolvers: typeof options })
  })
  afterAll(async () => { await sandbox.teardown() })
  beforeEach(async () => {
    for (const name of ['products_sub_optional_extras', 'products_optional_extras', 'product_models']) await query(`DELETE FROM ${table(name)}`)
    for (const pId of [PIZZA, BURGER]) await sandbox.db.models.Product.schema(sandbox.db.tenant).create({ pId, idStore: TENANT_ID, pName: pId, pCode: pId, pState: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
    expect(await save()).toMatchObject({ success: true })
    for (const [name, code] of [['Ajo', 'ajo'], ['Rosada', 'rosada']]) expect(await addOption(name, code)).toMatchObject({ success: true })
  })

  describe('guardar un grupo', () => {
    it('crea el grupo con su regla; repetirlo no lo duplica y editar cambia solo ese grupo', async () => {
      expect(await rows()).toEqual([saved])
      expect(await save()).toMatchObject({ success: true })
      expect(await rows()).toEqual([saved])
      await save({ code: 'BORDES', OptionalProName: 'Bordes', numbersOptionalOnly: 1, numbersOptionalMin: 0 })
      expect(await save({ OptionalProName: 'Aderezos', numbersOptionalOnly: 3, numbersOptionalMin: 0, required: 0 })).toMatchObject({ success: true })
      expect(await rows()).toEqual([
        { ...saved, code: 'BORDES', OptionalProName: 'Bordes', numbersOptionalOnly: 1, numbersOptionalMin: 0, required: 0 },
        { ...saved, OptionalProName: 'Aderezos', numbersOptionalOnly: 3, numbersOptionalMin: 0, required: 0 }
      ])
    })

    it.each([
      ['mínimo mayor que el máximo', { numbersOptionalMin: 3 }],
      ['nombre de una letra', { OptionalProName: 'S' }],
      ['sin código', { code: '' }],
      ['producto que no es un identificador', { pId: 'pizza' }]
    ])('%s: no cambia nada', async (_name, input) => {
      expect(await save(input)).toMatchObject({ success: false })
      expect(await rows()).toEqual([saved])
    })

    it('un código que ya es de otro producto no toca el grupo ajeno ni crea otro', async () => {
      expect(await save({ pId: BURGER, OptionalProName: 'Panes' })).toMatchObject({ success: false, message: 'No fue posible guardar el grupo. Recarga la página e intenta de nuevo.' })
      expect(await rows()).toEqual([saved])
    })

    it('un grupo que otra persona eliminó no se edita ni reaparece', async () => {
      await remove(1)
      expect(await save({ OptionalProName: 'Aderezos' })).toMatchObject({ success: false, message: 'El grupo «Salsas» está eliminado. Restáuralo desde Complementos eliminados para editarlo.' })
      expect(await rows()).toEqual([{ ...saved, state: 0 }])
    })
  })

  describe('eliminar y restaurar un grupo', () => {
    it('sale del producto y aparece entre los eliminados; restaurarlo lo devuelve con sus opciones y su regla', async () => {
      expect(await remove(1)).toMatchObject({ success: true, message: 'Grupo eliminado. Puedes restaurarlo desde Complementos eliminados.' })
      expect(await list()).toEqual([])
      const [deleted] = await list(true)

      expect(deleted).toMatchObject({ code: 'SALSAS', OptionalProName: 'Salsas' })
      expect((deleted.ExtProductFoodsSubOptionalAll as Array<{ OptionalSubProName: string }>).map(option => option.OptionalSubProName).sort()).toEqual(['Ajo', 'Rosada'])
      expect(await list(true, BURGER)).toEqual([])

      expect(await remove(0)).toMatchObject({ success: true, message: 'Grupo restaurado.' })
      expect(await list(true)).toEqual([])
      expect(await rows()).toEqual([saved])
      expect((await list())[0].ExtProductFoodsSubOptionalAll).toHaveLength(2)
    })

    it('la opción que ya estaba eliminada antes que el grupo no vuelve con él', async () => {
      await removeOption(1)
      await remove(1)
      await remove(0)
      expect(await optionRows()).toEqual(['ajo Ajo 0', 'rosada Rosada 1'])
    })

    it('sin estado, con uno ajeno o con un código que no existe no cambia nada', async () => {
      await remove(1)
      for (const state of [undefined, -1, 2]) expect(await remove(state)).toMatchObject({ success: false, message: 'Indica si quieres eliminar o restaurar el grupo.' })
      expect(await remove(1, 'NOEXISTE')).toMatchObject({ success: false, message: 'No se encontró el grupo de opciones.' })
      expect(await rows()).toEqual([{ ...saved, state: 0 }])
    })

    it('doble envío: queda eliminado, sin volver a activarse', async () => {
      expect((await Promise.all([remove(1), remove(1)])).map(answer => answer.success)).toEqual([true, true])
      expect(await rows()).toEqual([{ ...saved, state: 0 }])
    })
  })

  describe('opciones', () => {
    it('eliminar saca solo esa opción; repetirlo la deja igual y restaurarla la devuelve', async () => {
      for (const _attempt of [1, 2]) {
        expect(await removeOption(1)).toMatchObject({ success: true, message: 'Opción eliminada.' })
        expect(await optionRows()).toEqual(['ajo Ajo 0', 'rosada Rosada 1'])
      }
      expect(await removeOption(0)).toMatchObject({ success: true })
      expect(await optionRows()).toEqual(['ajo Ajo 1', 'rosada Rosada 1'])
    })

    it('sin estado, con uno ajeno o una opción que no existe no cambia nada', async () => {
      await removeOption(1)
      for (const state of [undefined, -1, 2]) expect(await removeOption(state)).toMatchObject({ success: false, message: 'Indica si quieres eliminar o restaurar la opción.' })
      expect(await removeOption(1, 'no-existe')).toMatchObject({ success: false, message: 'No se encontró la opción.' })
      expect(await optionRows()).toEqual(['ajo Ajo 0', 'rosada Rosada 1'])
    })

    it('otra persona la renombró: se elimina la misma opción con su nombre nuevo, y crearla de más se deshace eliminándola', async () => {
      await rename('Ajo asado')
      expect(await removeOption(1)).toMatchObject({ success: true })
      expect(await optionRows()).toEqual(['ajo Ajo asado 0', 'rosada Rosada 1'])
      await addOption('Tártara', 'tartara')
      await removeOption(1, 'tartara')
      const [group] = await list()

      expect((group.ExtProductFoodsSubOptionalAll as Array<{ OptionalSubProName: string }>).map(option => option.OptionalSubProName)).toEqual(['Rosada'])
    })
  })
})
