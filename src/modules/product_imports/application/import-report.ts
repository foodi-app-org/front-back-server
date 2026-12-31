import { formatMinor } from 'exact-cart-totals'

import type { JobStatus, RowState } from '../domain/product-import'
import {
 summarizeImport, type SummaryFacts, type TaxBucket
} from '../domain/profitability'
import {
 csvCell, neutralize, REQUIRED_MARK, TEMPLATE_COLUMNS
} from './import-template'
import type { ImportJobRecord, ImportRowRecord } from './product-import.service'

/** Lo que el trabajo hizo realmente (tipo `ProductImportReport` del contrato). */
export interface ImportReport {
  created: number
  updated: number
  skipped: number
  failed: number
  categoriesCreated: number
  supplierLinks: number
  unitsIn: number
  inventoryValue: string
  potentialSale: string
  potentialProfit: string | null
  weightedMarginPercent: string | null
  lossRows: number
  stockMovements: number
  purchasesRegistered: number
  journalEntries: number
  durationMs: number | null
  taxDistribution: TaxBucket[]
}

/**
 * Reporte final a partir de las filas: cuenta lo que cada fila DONE dejó registrado (`result`), no lo planeado.
 * Valor potencial, utilidad, margen y distribución tributaria usan el mismo cálculo del resumen, con las unidades
 * que entraron de verdad.
 */
export function buildImportReport (job: Pick<ImportJobRecord, 'startedAt'>, rows: readonly ImportRowRecord[], finishedAt: Date): ImportReport {
  const done = rows.filter(row => row.evaluation.state === 'DONE')
  const facts: SummaryFacts[] = done.map(row => {
    const unitsIn = row.result?.unitsIn ?? 0

    return {
      kind: row.evaluation.kind, state: 'READY', action: row.evaluation.action, stockMode: unitsIn > 0 ? 'OPENING' : 'NONE', errorCount: 0, warningCount: 0, unitsIn,
      documentKey: null, unresolvedCategory: null, unresolvedSupplier: null, category: null, supplier: null, createCategory: false, linkSupplier: false, profit: row.evaluation.profit
    }
  })
  const totals = summarizeImport(facts, null)
  const sum = (pick: (row: ImportRowRecord) => number): number => done.reduce((total, row) => total + pick(row), 0)

  return {
    created: sum(row => (row.result?.created ? 1 : 0)),
    updated: sum(row => (row.evaluation.action === 'UPDATE' ? 1 : 0)),
    skipped: rows.filter(row => row.evaluation.state === 'SKIPPED').length,
    failed: rows.filter(row => row.evaluation.state === 'FAILED').length,
    categoriesCreated: sum(row => (row.result?.categoryCreated ? 1 : 0)),
    supplierLinks: sum(row => (row.result?.supplierLinked ? 1 : 0)),
    unitsIn: totals.unitsIn,
    inventoryValue: formatMinor(done.reduce((total, row) => total + BigInt(row.result?.inventoryValueMinor ?? '0'), 0n)),
    potentialSale: totals.potentialSale,
    potentialProfit: totals.potentialProfit,
    weightedMarginPercent: totals.weightedMarginPercent,
    lossRows: totals.lossRows,
    stockMovements: sum(row => row.result?.stockMovements ?? 0),
    purchasesRegistered: new Set(done.map(row => row.result?.purchaseDocument).filter(Boolean)).size,
    journalEntries: sum(row => row.result?.journalEntries ?? 0),
    durationMs: job.startedAt === null ? null : Math.max(0, finishedAt.getTime() - job.startedAt.getTime()),
    taxDistribution: totals.taxDistribution
  }
}

const STATUS_LABEL: Readonly<Record<JobStatus, string>> = {
  PENDING: 'Borrador', VALIDATING: 'Validando', QUEUED: 'En cola', PROCESSING: 'Procesando', COMPLETED: 'Completada',
  COMPLETED_WITH_ERRORS: 'Completada con errores', CANCELLED: 'Cancelada', FAILED: 'Fallida'
}
const ROW_LABEL: Readonly<Record<RowState, string>> = {
  READY: 'Pendiente', BLOCKED: 'Con errores', NEEDS_DECISION: 'Sin decidir', SKIPPED: 'Omitida', PROCESSING: 'En proceso', DONE: 'Procesada', FAILED: 'Fallida'
}
const ACTION_LABEL = { CREATE: 'Crear', UPDATE: 'Actualizar', SKIP: 'Omitir' } as const
/** Toda celda exportada sale neutralizada contra fórmulas y con el entrecomillado de CSV. */
const line = (cells: ReadonlyArray<string | number | null>): string => cells.map(cell => csvCell(neutralize(cell === null ? '' : String(cell)))).join(';')
const csv = (lines: readonly string[]): string => `﻿${lines.join('\r\n')}\r\n`

/** Reporte final: resumen del trabajo y detalle por fila con su estado y motivo. */
export function reportCsv (job: Pick<ImportJobRecord, 'fileName' | 'status' | 'totalRows'>, report: ImportReport | null, rows: readonly ImportRowRecord[]): string {
  const summary: Array<[string, string | number | null]> = [
    ['Archivo', job.fileName], ['Estado', STATUS_LABEL[job.status]], ['Filas', job.totalRows],
    ...(report === null ? [] : [
      ['Productos creados', report.created], ['Productos actualizados', report.updated], ['Filas omitidas', report.skipped], ['Filas fallidas', report.failed],
      ['Categorías creadas', report.categoriesCreated], ['Vínculos con proveedor', report.supplierLinks], ['Unidades ingresadas', report.unitsIn],
      ['Valor del inventario ingresado', report.inventoryValue], ['Valor potencial de venta', report.potentialSale], ['Utilidad potencial', report.potentialProfit],
      ['Ganancia promedio (%)', report.weightedMarginPercent], ['Filas con pérdida', report.lossRows], ['Movimientos de inventario', report.stockMovements],
      ['Compras registradas', report.purchasesRegistered], ['Asientos contables', report.journalEntries],
      ...report.taxDistribution.map(bucket => [`Impuesto: ${bucket.label}`, `${bucket.rows} filas; base ${bucket.saleBase}; impuesto ${bucket.taxAmount}`] as [string, string])
    ] as Array<[string, string | number | null]>)
  ]

  return csv([
    ...summary.map(line),
    '',
    line(['Fila', 'Nombre', 'Código de barras', 'Código interno (SKU)', 'Acción', 'Estado', 'Unidades', 'Motivo']),
    ...rows.map(row => line([
      row.rowNumber, row.row.name ?? row.raw.name, row.row.barcode ?? row.raw.barcode, row.row.sku ?? row.raw.sku, ACTION_LABEL[row.evaluation.action],
      ROW_LABEL[row.evaluation.state], row.result?.unitsIn ?? 0, row.error
    ]))
  ])
}

/** Filas fallidas con las columnas de la plantilla y el motivo: se corrigen y se vuelven a importar tal cual. */
export function failedRowsCsv (rows: readonly ImportRowRecord[]): string {
  return csv([
    line([...TEMPLATE_COLUMNS.map(column => `${column.header}${column.required ? REQUIRED_MARK : ''}`), 'Motivo']),
    ...rows.filter(row => row.evaluation.state === 'FAILED').map(row => line([...TEMPLATE_COLUMNS.map(column => row.raw[column.key] ?? null), row.error]))
  ])
}
