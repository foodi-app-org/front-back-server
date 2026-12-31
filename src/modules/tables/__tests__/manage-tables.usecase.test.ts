import { ManageTablesUseCase, TableCatalogError } from '../application/use-cases/manage-tables.usecase'
import { Table, TableStateEnum } from '../domain/entities/tables.entity'
import type { TableRepository } from '../domain/repositories/shopping.repository'

const memoryRepository = (open: string[] = []) => {
  const rows = new Map<string, Table>()
  const saved: Array<{ tableId: string; layout: unknown }> = []
  let seq = 0
  const repository: TableRepository = {
    createMany: async tables => tables.map(table => {
      const created = new Table(`t-${++seq}`, table.tableName, table.seats, table.section, table.tableState)

      rows.set(String(created.tableId), created)

      return created
    }),
    getAll: async () => [...rows.values()],
    findById: async id => rows.get(id) ?? null,
    update: async (id, patch) => {
      const current = rows.get(id)

      if (!current) return null
      const next = new Table(id, patch.tableName ?? current.tableName, patch.seats ?? current.seats, patch.section ?? current.section, patch.tableState ?? current.tableState)

      rows.set(id, next)

      return next
    },
    hasActiveSession: async id => open.includes(id),
    deactivateIfFree: async id => {
      const current = rows.get(id)

      if (!current) return 'missing'
      if (open.includes(id)) return 'busy'
      rows.set(id, new Table(id, current.tableName, current.seats, current.section, TableStateEnum.UNAVAILABLE))

      return 'ok'
    },
    saveLayouts: async entries => { saved.push(...entries) }
  }

  return { repository, rows, saved }
}
const codeOf = async (promise: Promise<unknown>) => {
  try { await promise

 return 'OK' } catch (error) { return error instanceof TableCatalogError ? error.code : String(error) }
}

describe('ManageTablesUseCase', () => {
  it('crea una mesa normalizando nombre y sección', async () => {
    const { repository } = memoryRepository()
    const [table] = await new ManageTablesUseCase(repository).create([{ tableName: '  Mesa   1 ', seats: 4, section: ' Terraza ' }])

    expect(table).toMatchObject({ tableName: 'Mesa 1', seats: 4, section: 'Terraza', tableState: TableStateEnum.ACTIVE })
  })

  it('rechaza nombres vacíos, largos, duplicados (sin importar mayúsculas) y asientos fuera de rango', async () => {
    const { repository } = memoryRepository()
    const useCase = new ManageTablesUseCase(repository)

    await useCase.create([{ tableName: 'Mesa 1', seats: 4 }])
    expect(await codeOf(useCase.create([{ tableName: ' ', seats: 4 }]))).toBe('TABLE_NAME_REQUIRED')
    expect(await codeOf(useCase.create([{ tableName: 'x'.repeat(41), seats: 4 }]))).toBe('TABLE_NAME_TOO_LONG')
    expect(await codeOf(useCase.create([{ tableName: 'mesa  1', seats: 4 }]))).toBe('TABLE_NAME_TAKEN')
    expect(await codeOf(useCase.create([{ tableName: 'Mesa 2', seats: 0 }]))).toBe('TABLE_INVALID_SEATS')
    expect(await codeOf(useCase.create([{ tableName: 'Mesa 2', seats: 31 }]))).toBe('TABLE_INVALID_SEATS')
    expect(await codeOf(useCase.create([{ tableName: 'Mesa 2', seats: 2.5 }]))).toBe('TABLE_INVALID_SEATS')
  })

  it('lote: todas o ninguna; detecta duplicados dentro del mismo lote', async () => {
    const { repository, rows } = memoryRepository()
    const useCase = new ManageTablesUseCase(repository)

    expect(await codeOf(useCase.create([{ tableName: 'Mesa 1', seats: 4 }, { tableName: 'MESA 1', seats: 2 }]))).toBe('TABLE_NAME_TAKEN')
    expect(rows.size).toBe(0)
    const created = await useCase.create(Array.from({ length: 5 }, (_, i) => ({ tableName: `Mesa ${i + 1}`, seats: 4, section: 'Salón' })))

    expect(created.map(table => table.tableName)).toEqual(['Mesa 1', 'Mesa 2', 'Mesa 3', 'Mesa 4', 'Mesa 5'])
    expect(await codeOf(useCase.create([]))).toBe('TABLE_EMPTY_BATCH')
    expect(await codeOf(useCase.create(Array.from({ length: 51 }, (_, i) => ({ tableName: `X${i}`, seats: 1 }))))).toBe('TABLE_BATCH_TOO_LARGE')
  })

  it('edita nombre, asientos y sección; renombrar a uno existente falla; el mismo nombre con otro formato se permite', async () => {
    const { repository } = memoryRepository()
    const useCase = new ManageTablesUseCase(repository)
    const [a] = await useCase.create([{ tableName: 'Mesa 1', seats: 4 }, { tableName: 'Mesa 2', seats: 4 }])

    expect(await useCase.update(String(a.tableId), { tableName: 'mesa 1', seats: 6, section: 'Terraza' })).toMatchObject({ tableName: 'mesa 1', seats: 6, section: 'Terraza' })
    expect(await codeOf(useCase.update(String(a.tableId), { tableName: 'Mesa 2' }))).toBe('TABLE_NAME_TAKEN')
    expect(await codeOf(useCase.update('nope', { seats: 2 }))).toBe('TABLE_NOT_FOUND')
  })

  it('no desactiva una mesa con cuenta abierta; sí una libre, y se puede reactivar', async () => {
    const { repository } = memoryRepository(['t-1'])
    const useCase = new ManageTablesUseCase(repository)

    await useCase.create([{ tableName: 'Mesa 1', seats: 4 }, { tableName: 'Mesa 2', seats: 4 }])
    expect(await codeOf(useCase.update('t-1', { active: false }))).toBe('TABLE_HAS_OPEN_SESSION')
    expect(await useCase.update('t-2', { active: false })).toMatchObject({ tableState: TableStateEnum.UNAVAILABLE })
    expect(await useCase.update('t-2', { active: true })).toMatchObject({ tableState: TableStateEnum.ACTIVE })
  })

  it('guarda la distribución normalizada (todas o ninguna) y rechaza mesas inexistentes o valores absurdos', async () => {
    const { repository, saved } = memoryRepository()
    const useCase = new ManageTablesUseCase(repository)

    await useCase.create([{ tableName: 'Mesa 1', seats: 2 }, { tableName: 'Mesa 2', seats: 4 }])
    expect(await useCase.saveLayout([
      { tableId: 't-1', layout: { x: 1.23456, z: -2, rotation: 7, chairs: [{ x: 0.8, z: 0, rotation: Math.PI }] } },
      { tableId: 't-2', layout: JSON.stringify({ x: 4, z: 0, rotation: 0, chairs: null }) }
    ])).toBe(2)
    expect(saved[0]).toEqual({ tableId: 't-1', layout: { x: 1.235, z: -2, rotation: expect.closeTo(7 - 2 * Math.PI, 3), chairs: [{ x: 0.8, z: 0, rotation: expect.closeTo(Math.PI, 3) }] } })
    expect(saved[1].layout).toEqual({ x: 4, z: 0, rotation: 0, chairs: null })
    saved.length = 0
    expect(await codeOf(useCase.saveLayout([{ tableId: 't-1', layout: { x: 1, z: 1 } }, { tableId: 'nope', layout: { x: 0, z: 0 } }]))).toBe('TABLE_NOT_FOUND')
    expect(await codeOf(useCase.saveLayout([{ tableId: 't-1', layout: { x: 500, z: 0 } }]))).toBe('TABLE_LAYOUT_INVALID')
    expect(await codeOf(useCase.saveLayout([{ tableId: 't-1', layout: { x: 0, z: 0, chairs: [{ x: 9, z: 0 }] } }]))).toBe('TABLE_LAYOUT_INVALID')
    expect(await codeOf(useCase.saveLayout([{ tableId: 't-1', layout: 'no-json' }]))).toBe('TABLE_LAYOUT_INVALID')
    expect(await codeOf(useCase.saveLayout([{ tableId: 't-1', layout: { x: 0, z: 0 } }, { tableId: 't-1', layout: { x: 1, z: 0 } }]))).toBe('TABLE_LAYOUT_DUPLICATED')
    expect(saved).toHaveLength(0)
  })

  it('layout null devuelve la mesa a la distribución automática', async () => {
    const { repository, saved } = memoryRepository()
    const useCase = new ManageTablesUseCase(repository)

    await useCase.create([{ tableName: 'Mesa 1', seats: 2 }])
    expect(await useCase.saveLayout([{ tableId: 't-1', layout: null }])).toBe(1)
    expect(saved).toEqual([{ tableId: 't-1', layout: null }])
  })
})
