import { Table, TableStateEnum } from '../../domain/entities/tables.entity'
import { normalizeFloorLayout } from '../../domain/floor-layout'
import type { TableRepository } from '../../domain/repositories/shopping.repository'

export const MIN_TABLE_SEATS = 1
export const MAX_TABLE_SEATS = 30
export const MAX_TABLES_PER_BATCH = 50
const MAX_NAME = 40
const MAX_SECTION = 40

export interface TableFieldError { message: string; path: string; type: string }

export class TableCatalogError extends Error {
  constructor (readonly code: string, message: string, readonly errors: TableFieldError[] = []) {
    super(message)
    this.name = 'TableCatalogError'
  }
}

export interface TableDraft { tableName: string; seats: number; section?: string | null }
export interface TableChanges { tableName?: string | null; seats?: number | null; section?: string | null; active?: boolean | null }

const normalizeName = (value: unknown): string => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
const key = (name: string): string => name.toLocaleLowerCase('es')
const validateName = (name: string, path = 'tableName'): void => {
  if (name === '') throw new TableCatalogError('TABLE_NAME_REQUIRED', 'El nombre de la mesa es obligatorio', [{ message: 'Escribe un nombre', path, type: 'any.required' }])
  if (name.length > MAX_NAME) throw new TableCatalogError('TABLE_NAME_TOO_LONG', `El nombre admite máximo ${MAX_NAME} caracteres`, [{ message: `Máximo ${MAX_NAME} caracteres`, path, type: 'string.max' }])
}
const validateSeats = (seats: unknown): number => {
  const value = Number(seats)

  if (!Number.isInteger(value) || value < MIN_TABLE_SEATS || value > MAX_TABLE_SEATS) {
    throw new TableCatalogError('TABLE_INVALID_SEATS', `Los asientos deben estar entre ${MIN_TABLE_SEATS} y ${MAX_TABLE_SEATS}`,
      [{ message: `Entre ${MIN_TABLE_SEATS} y ${MAX_TABLE_SEATS}`, path: 'seats', type: 'number.range' }])
  }

  return value
}
const normalizeSection = (value: unknown): string => {
  const section = normalizeName(value)

  if (section.length > MAX_SECTION) throw new TableCatalogError('TABLE_SECTION_TOO_LONG', `La sección admite máximo ${MAX_SECTION} caracteres`, [{ message: `Máximo ${MAX_SECTION} caracteres`, path: 'section', type: 'string.max' }])

  return section
}
const duplicated = (name: string): TableCatalogError =>
  new TableCatalogError('TABLE_NAME_TAKEN', `Ya existe una mesa llamada «${name}»`, [{ message: 'Ese nombre ya está en uso', path: 'tableName', type: 'any.unique' }])

/**
 * Table catalog rules (the floor plan the POS works on):
 * - unique name per store (case/space-insensitive), 1–40 chars; 1–30 seats; optional section;
 * - batch creation is all-or-none and never collides with existing names;
 * - a table with an open tab cannot be deactivated (it would hide a pending account);
 * - tables are never deleted: sales and tabs keep referencing them (deactivate instead).
 */
export class ManageTablesUseCase {
  constructor (private readonly repository: TableRepository) {}

  async create (drafts: TableDraft[]): Promise<Table[]> {
    if (drafts.length === 0) throw new TableCatalogError('TABLE_EMPTY_BATCH', 'Indica al menos una mesa')
    if (drafts.length > MAX_TABLES_PER_BATCH) throw new TableCatalogError('TABLE_BATCH_TOO_LARGE', `Máximo ${MAX_TABLES_PER_BATCH} mesas por operación`)
    const taken = new Set((await this.repository.getAll()).map(table => key(normalizeName(table.tableName))))
    const tables = drafts.map(draft => {
      const name = normalizeName(draft.tableName)

      validateName(name)
      if (taken.has(key(name))) throw duplicated(name)
      taken.add(key(name))

      return new Table(undefined, name, validateSeats(draft.seats), normalizeSection(draft.section), TableStateEnum.ACTIVE)
    })

    // Two devices at once both passed the check above: it is repeated with the tables locked.
    return this.repository.createMany(tables, existing => {
      const now = new Set(existing.map(table => key(normalizeName(table.tableName))))
      const clash = tables.find(table => now.has(key(table.tableName)))

      if (clash) throw duplicated(clash.tableName)
    })
  }

  /**
   * Floor plan: saves where each table (and its chairs) stands. All or none; every
   * table must exist. Collisions are resolved by the editor; the server guarantees
   * sane values (inside the plan, chairs near their table).
   * @param entries - Table id + layout (untrusted JSON).
   * @returns Number of tables saved.
   */
  async saveLayout (entries: Array<{ tableId: string; layout: unknown }>): Promise<number> {
    if (entries.length === 0) throw new TableCatalogError('TABLE_EMPTY_BATCH', 'No hay cambios en la distribución')
    if (entries.length > 500) throw new TableCatalogError('TABLE_BATCH_TOO_LARGE', 'Demasiadas mesas en una sola operación')
    const known = new Set((await this.repository.getAll()).map(table => String(table.tableId)))
    const seen = new Set<string>()
    const normalized = entries.map(entry => {
      const tableId = String(entry.tableId)

      if (!known.has(tableId)) throw new TableCatalogError('TABLE_NOT_FOUND', 'Una de las mesas ya no existe. Recarga el plano.')
      if (seen.has(tableId)) throw new TableCatalogError('TABLE_LAYOUT_DUPLICATED', 'La misma mesa aparece dos veces')
      seen.add(tableId)
      // null = back to the automatic layout.
      if (entry.layout === null || entry.layout === undefined) return { tableId, layout: null }
      const result = normalizeFloorLayout(entry.layout)

      if ('error' in result) throw new TableCatalogError('TABLE_LAYOUT_INVALID', result.error)

      return { tableId, layout: result.layout }
    })

    await this.repository.saveLayouts(normalized)

    return normalized.length
  }

  async update (tableId: string, changes: TableChanges): Promise<Table> {
    const current = await this.repository.findById(tableId)

    if (!current) throw new TableCatalogError('TABLE_NOT_FOUND', 'La mesa no existe')
    const patch: Partial<Pick<Table, 'tableName' | 'seats' | 'section' | 'tableState'>> = {}

    if (changes.tableName !== undefined && changes.tableName !== null) {
      const name = normalizeName(changes.tableName)

      validateName(name)
      if (key(name) !== key(normalizeName(current.tableName))) {
        const others = await this.repository.getAll()

        if (others.some(table => table.tableId !== tableId && key(normalizeName(table.tableName)) === key(name))) throw duplicated(name)
      }
      patch.tableName = name
    }
    if (changes.seats !== undefined && changes.seats !== null) patch.seats = validateSeats(changes.seats)
    if (changes.section !== undefined && changes.section !== null) patch.section = normalizeSection(changes.section)
    if (changes.active !== undefined && changes.active !== null) {
      const next = changes.active ? TableStateEnum.ACTIVE : TableStateEnum.UNAVAILABLE

      if (next === TableStateEnum.UNAVAILABLE && Number(current.tableState) !== TableStateEnum.UNAVAILABLE) {
        // Atomic check-and-write (row lock): no open tab can slip in between.
        const result = await this.repository.deactivateIfFree(tableId)

        if (result === 'busy') throw new TableCatalogError('TABLE_HAS_OPEN_SESSION', 'La mesa tiene una cuenta abierta. Cóbrala o cancélala antes de desactivarla.')
        if (result === 'missing') throw new TableCatalogError('TABLE_NOT_FOUND', 'La mesa no existe')
      } else {
        patch.tableState = next
      }
    }
    if (Object.keys(patch).length === 0) return (await this.repository.findById(tableId)) ?? current
    const name = patch.tableName
    const updated = await this.repository.update(tableId, patch, name === undefined || key(name) === key(normalizeName(current.tableName)) ? undefined : existing => {
      if (existing.some(table => table.tableId !== tableId && key(normalizeName(table.tableName)) === key(name))) throw duplicated(name)
    })

    if (!updated) throw new TableCatalogError('TABLE_NOT_FOUND', 'La mesa no existe')

    return updated
  }
}
