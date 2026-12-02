import type { FloorLayout } from '../floor-layout'
import { Table } from '../entities/tables.entity'

export interface TableRepository {
  /** Creates several tables atomically (all or none). */
  createMany(tables: Table[]): Promise<Table[]>
  getAll(): Promise<Table[]>
  findById(tableId: string): Promise<Table | null>
  update(tableId: string, patch: Partial<Pick<Table, 'tableName' | 'seats' | 'section' | 'tableState'>>): Promise<Table | null>
  /** Whether the table has an open tab (OPEN / PAYMENT_PENDING). */
  hasActiveSession(tableId: string): Promise<boolean>
  /**
   * Deactivates atomically: locks the table row, checks there is no open tab and
   * writes, in one transaction (an opening in progress is serialized by the same lock).
   */
  deactivateIfFree(tableId: string): Promise<'ok' | 'busy' | 'missing'>
  /** Saves the floor-plan arrangement of several tables atomically. */
  saveLayouts(entries: Array<{ tableId: string; layout: FloorLayout | null }>): Promise<void>
}
