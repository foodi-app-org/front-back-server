/** @jest-environment node */
import { createTenantSandbox } from '../../cash_management/__tests__/support/tenant-sandbox'

/**
 * Opciones (sub-opciones) eliminadas de un producto, con el grupo al que pertenecían, contra un tenant SQLite real.
 * - la consulta lista solo las desactivadas del producto pedido y nombra su grupo (aunque el grupo también esté eliminado);
 * - restaurar una opción no puede dejar dos opciones iguales activas en el mismo grupo.
 */
const STORE = 'deleted-options-it'
const sandbox = createTenantSandbox(STORE, { id: 'owner-1' })

jest.setTimeout(120_000)

describe('Opciones eliminadas — integración SQLite', () => {
  let ProductSubOptionalServicesTenantFactory: typeof import('../main/factories/product-optional-extra-services.factory').ProductSubOptionalServicesTenantFactory
  const services = () => ProductSubOptionalServicesTenantFactory(STORE)

  beforeAll(async () => {
    await sandbox.setup()
    ;({ ProductSubOptionalServicesTenantFactory } = await import('../main/factories/product-optional-extra-services.factory'))
    const { models } = sandbox.db
    const tenant = sandbox.db.tenant
    for (const pId of ['p1', 'p2']) {
      await models.Product.schema(tenant).create({ pId, pName: pId, pCode: pId, pState: 1, sTateLogistic: 1, ProPrice: 1000, stock: 0, manageStock: false } as never)
    }
    const group = (opExPid: string, pId: string, name: string, code: string, state = 1) => models.ProductOptionalExtra.schema(tenant).create({
      opExPid, pId, idStore: STORE, OptionalProName: name, code, state, required: 0, numbersOptionalOnly: 1 } as never)
    const option = (opSubExPid: string, pId: string, name: string, code: string, state: number) => models.ProductSubOptionalExtra.schema(tenant).create({
      opSubExPid, pId, idStore: STORE, OptionalSubProName: name, exCodeOptionExtra: code, exCode: `ex-${opSubExPid}`, state } as never)

    await group('g-tomar', 'p1', 'De tomar', 'C-TOMAR')
    await group('g-borrado', 'p1', 'Salsas', 'C-SALSAS', 0)
    await group('g-otro', 'p2', 'Tamaño', 'C-TAM')
    await option('o-mango', 'p1', 'Jugo de mango', 'C-TOMAR', 1)
    await option('o-coco', 'p1', 'Jugo de coco', 'C-TOMAR', 0)
    await option('o-coco-dup', 'p1', 'Jugo de coco', 'C-TOMAR', 1) // activa con el mismo nombre que la eliminada
    await option('o-papaya', 'p1', 'Papaya', 'C-TOMAR', 0)
    await option('o-picante', 'p1', 'Picante', 'C-SALSAS', 0) // su grupo también está eliminado
    await option('o-grande', 'p2', 'Grande', 'C-TAM', 0) // otro producto
  })
  afterAll(async () => { await sandbox.teardown() })

  it('lista solo las opciones desactivadas del producto, con el nombre y estado de su grupo', async () => {
    const result = await services().getDeletedByProductId.execute('p1')
    expect(result.success).toBe(true)
    const rows = result.data as Array<{ opSubExPid: string, groupName: string | null, groupState: number | null }>
    expect(rows.map(row => row.opSubExPid).sort()).toEqual(['o-coco', 'o-papaya', 'o-picante'])
    expect(rows.find(row => row.opSubExPid === 'o-coco')).toMatchObject({ groupName: 'De tomar', groupState: 1 })
    expect(rows.find(row => row.opSubExPid === 'o-picante')).toMatchObject({ groupName: 'Salsas', groupState: 0 })
  })

  it('un producto sin opciones eliminadas, o sin id, devuelve lista vacía', async () => {
    expect((await services().getDeletedByProductId.execute('no-existe')).data).toEqual([])
    expect((await services().getDeletedByProductId.execute('')).data).toEqual([])
  })

  it('restaurar una opción cuyo nombre ya está activo en el grupo se rechaza y no cambia nada', async () => {
    const result = await services().delete.execute({ code: 'o-coco', state: 0 })
    expect(result.success).toBe(false)
    expect(result.message).toMatch(/ya está activa en este grupo/)
    const still = (await services().getDeletedByProductId.execute('p1')).data as Array<{ opSubExPid: string }>
    expect(still.map(row => row.opSubExPid)).toContain('o-coco')
  })

  it('restaurar una opción sin duplicados la reactiva y deja de estar en la lista de eliminadas', async () => {
    const result = await services().delete.execute({ code: 'o-papaya', state: 0 })
    expect(result.success).toBe(true)
    const rows = (await services().getDeletedByProductId.execute('p1')).data as Array<{ opSubExPid: string }>
    expect(rows.map(row => row.opSubExPid)).not.toContain('o-papaya')
  })
})
