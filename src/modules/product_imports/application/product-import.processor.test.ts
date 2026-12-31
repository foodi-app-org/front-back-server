/** @jest-environment node */
import { minor } from 'exact-cart-totals'

import {
 type ImportCapabilities, type ImportJobContext, ProductImportError, requiredCapabilities, type RowEvaluation
} from '../domain/product-import'
import {
 failureMessage, type ImportWriter, type ProcessingStore, productIdOf, ProductImportProcessor, purchaseKeyOf, type RowMark
} from './product-import.processor'
import {
 type ImportJobRecord, type ImportRowRecord, type RowSelection, unvalidated
} from './product-import.service'

const capabilities: ImportCapabilities = { createProducts: true, updateProducts: true, createCategories: true, linkSuppliers: true, openInventory: true, registerPurchases: true, adjustInventory: true, approveInventory: false, manageTax: false }
const context: ImportJobContext = { actorId: 'user-1', actorName: 'Ana', capabilities }
const DOCUMENT = { key: 'F-1', supplierId: 's-1', docKind: 'ELECTRONIC_INVOICE', docPrefix: 'FE', docNumber: '10', issueDate: '2026-12-01', dueDate: null }
const row = (rowNumber: number, name: string, evaluation: Partial<RowEvaluation> = {}): ImportRowRecord => ({
  id: `row-${rowNumber}`, jobId: 'job-1', rowNumber, operationKey: `imp-job-1-${rowNumber}`,
  raw: { name, barcode: null, sku: null, category: null, salePrice: null, unitCost: '100.00', quantity: 2, supplier: null, supplierSku: null, taxCode: null, purchaseTaxCode: 'IVA 19%', costIncludesTax: null },
  row: { name, barcode: null, sku: null, category: null, salePrice: '238.00', unitCost: '100.00', quantity: 2, supplier: null, supplierSku: null, taxCode: null, purchaseTaxCode: 'IVA_19', costIncludesTax: null },
  decisions: {}, evaluation: { ...unvalidated(), state: 'READY', action: 'CREATE', ...evaluation }, validatedHash: null, productId: null, result: null, error: null
})

/** Trabajo y filas en memoria: lo justo para ejercitar el orden y las marcas del procesador. */
function memory (rows: ImportRowRecord[], status: ImportJobRecord['status'] = 'QUEUED') {
  const job = { id: 'job-1', status, totalRows: rows.length, processedRows: 0, failedRows: 0, documents: [DOCUMENT], context, startedAt: new Date(), report: null, error: null } as unknown as ImportJobRecord
  const store: ProcessingStore = {
    claim: async () => { if (job.status !== 'QUEUED') return null; job.status = 'PROCESSING'

 return { ...job } },
    getJob: async () => ({ ...job }),
    rowsAfter: async (_jobId: string, after: number, limit: number, selection: RowSelection = {}) => rows
      .filter(item => item.rowNumber > after && (!selection.states || selection.states.includes(item.evaluation.state)) && (!selection.stockMode || item.evaluation.stockMode === selection.stockMode))
      .slice(0, limit).map(item => ({ ...item, evaluation: { ...item.evaluation } })),
    markRows: async (_jobId: string, marks: readonly RowMark[]) => {
      for (const mark of marks) {
        const target = rows.find(item => item.id === mark.id)

        if (!target) continue
        target.evaluation = { ...target.evaluation, state: mark.state }
        if (mark.error !== undefined) target.error = mark.error
        if (mark.productId !== undefined) target.productId = mark.productId
        if (mark.result !== undefined) target.result = mark.result
      }
    },
    progress: async () => {
      job.failedRows = rows.filter(item => item.evaluation.state === 'FAILED').length
      job.processedRows = job.failedRows + rows.filter(item => item.evaluation.state === 'DONE').length

      return { ...job }
    },
    finish: async (_jobId, patch) => { Object.assign(job, { status: patch.status, report: patch.report, error: patch.error })

 return { ...job } }
  }
  const calls: string[] = []
  const writer: ImportWriter = {
    ensureCategory: async name => { calls.push(`category:${name}`)

 return { id: 'cat-1', created: true } },
    ensureProduct: async product => {
      calls.push(`product:${product.name}`)
      if (product.name === 'Rechazado') throw new ProductImportError('PRODUCT_IMPORT_PRODUCT_REJECTED', 'Ya existe un producto con este código de barras.')

      return { created: true }
    },
    updateProduct: async productId => { calls.push(`update:${productId}`) },
    linkSupplier: async () => true,
    settle: async input => {
      calls.push(`settle:${input.row.rowNumber}`)
      const target = rows.find(item => item.id === input.row.id)

      if (target) { target.evaluation = { ...target.evaluation, state: 'DONE' }; target.productId = input.productId; target.result = input.result }

      return input.result
    },
    purchase: async input => { calls.push(`purchase:${input.key}:${input.lines.map(line => `${line.qty}x${line.unitPrice}`).join('+')}`)

 return { invoiceId: 'inv-1', lineCostsMinor: input.lines.map(line => String(BigInt(line.qty) * minor(line.unitPrice, 'unitPrice'))), stockMovements: input.lines.length, journalEntries: 2 } },
    flush: () => undefined
  }

  return { job, rows, store, writer, calls }
}

describe('procesador de importaciones', () => {
  it('una fila terminada nunca se reprocesa; las compras se registran al final, una por factura', async () => {
    const purchase = { stockMode: 'PURCHASE' as const, documentKey: 'F-1', unitsIn: 2, supplierId: 's-1', linkSupplier: true }
    const state = memory([row(2, 'Listo', { state: 'DONE' }), row(3, 'Catálogo'), row(4, 'Compra A', purchase), row(5, 'Compra B', { ...purchase, unitsIn: 5 })])
    const finished = await new ProductImportProcessor(state.store, state.writer).run('job-1')

    expect(finished).toMatchObject({ status: 'COMPLETED', processedRows: 4, failedRows: 0 })
    expect(state.calls).toEqual(['product:Catálogo', 'settle:3', 'product:Compra A', 'product:Compra B', `purchase:${purchaseKeyOf('job-1', 'F-1')}:2x100.00+5x100.00`])
    expect(state.rows.map(item => item.evaluation.state)).toEqual(['DONE', 'DONE', 'DONE', 'DONE'])
    // Kardex y asientos del documento se anotan una sola vez; el valor, por línea.
    expect(state.rows.slice(2).map(item => [item.result?.unitsIn, item.result?.inventoryValueMinor, item.result?.stockMovements, item.result?.journalEntries, item.result?.purchaseDocument]))
      .toEqual([[2, '20000', 2, 2, 'F-1'], [5, '50000', 0, 0, 'F-1']])
    expect(state.job.report).toMatchObject({ created: 3, failed: 0, unitsIn: 7, inventoryValue: '700.00', stockMovements: 2, journalEntries: 2, purchasesRegistered: 1, supplierLinks: 2 })
  })

  it('si una fila de la factura falla, la compra completa no se registra y el producto ya creado queda para el reintento', async () => {
    const purchase = { stockMode: 'PURCHASE' as const, documentKey: 'F-1', unitsIn: 2 }
    const state = memory([row(2, 'Compra A', purchase), row(3, 'Rechazado', purchase)])
    const finished = await new ProductImportProcessor(state.store, state.writer).run('job-1')

    expect(finished).toMatchObject({ status: 'COMPLETED_WITH_ERRORS', processedRows: 2, failedRows: 2 })
    expect(state.calls.some(call => call.startsWith('purchase:'))).toBe(false)
    expect(state.rows.map(item => [item.evaluation.state, item.error, item.productId])).toEqual([
      ['FAILED', 'La compra de la factura FE10 no se registró porque otra de sus filas falló. Corrígela y reintenta.', productIdOf('imp-job-1-2')],
      ['FAILED', 'Ya existe un producto con este código de barras.', null]
    ])
  })

  it('no toma un trabajo que no está en cola; una caída simulada deja el trabajo en proceso', async () => {
    expect(await new ProductImportProcessor(memory([row(2, 'A')], 'COMPLETED').store, memory([]).writer).run('job-1')).toBeNull()
    const state = memory([row(2, 'A'), row(3, 'B')])

    expect(await new ProductImportProcessor(state.store, state.writer, { crashBefore: units => units >= 1 }).run('job-1')).toMatchObject({ status: 'PROCESSING' })
    expect(state.rows.map(item => item.evaluation.state)).toEqual(['DONE', 'READY'])
  })

  it('claves deterministas: mismo producto y misma compra en cada reintento', () => {
    expect(productIdOf('imp-job-1-2')).toBe(productIdOf('imp-job-1-2'))
    expect(productIdOf('imp-job-1-2')).not.toBe(productIdOf('imp-job-1-3'))
    expect(productIdOf('imp-job-1-2')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
    const key = purchaseKeyOf('0f8fad5b-d9cb-469f-a165-70867728950e', 's-1:FE1001')

    expect(key).toBe(purchaseKeyOf('0f8fad5b-d9cb-469f-a165-70867728950e', 's-1:FE1001'))
    expect(key).not.toBe(purchaseKeyOf('0f8fad5b-d9cb-469f-a165-70867728950e', 's-1:FE1002'))
    expect(key.length).toBeLessThanOrEqual(90)
  })

  it('motivos para el comerciante: negocio tal cual, contabilidad pendiente, y nada interno en lo inesperado', () => {
    expect(failureMessage(new ProductImportError('X', 'Las existencias cambiaron.'))).toBe('Las existencias cambiaron.')
    expect(failureMessage(Object.assign(new Error('El concepto no tiene cuenta'), { code: 'ACCOUNTING_CONCEPT_UNMAPPED' }))).toBe('Pendiente de configuración contable: El concepto no tiene cuenta. No se movió el inventario de esta fila.')
    expect(failureMessage(Object.assign(new Error('Validation error'), { name: 'SequelizeUniqueConstraintError' }))).toBe('Ya existe un producto con ese código de barras o esa referencia.')
    expect(failureMessage(new Error('SQLITE_BUSY: database is locked at /Users/x/db.sqlite'))).toBe('No se pudo procesar la fila por un error inesperado. Inténtalo de nuevo.')
    expect(failureMessage('boom')).toBe('No se pudo procesar la fila por un error inesperado. Inténtalo de nuevo.')
  })

  it('capacidades que exige cada fila', () => {
    const needs = (taxCode: string | null, evaluation: Partial<RowEvaluation>) => requiredCapabilities({ taxCode }, { ...unvalidated(), ...evaluation })

    expect(needs(null, { action: 'CREATE' })).toEqual(['createProducts'])
    expect(needs('IVA_5', { action: 'CREATE', createCategory: true, linkSupplier: true, stockMode: 'OPENING' })).toEqual(['createProducts', 'manageTax', 'createCategories', 'linkSuppliers', 'openInventory'])
    expect(needs('IVA_5', { action: 'UPDATE' })).toEqual([])
    expect(needs('IVA_5', { action: 'UPDATE', updateFields: ['SALE_PRICE'], stockMode: 'ADJUST' })).toEqual(['updateProducts', 'adjustInventory'])
    expect(needs('IVA_5', { action: 'UPDATE', updateFields: ['TAX'], stockMode: 'PURCHASE' })).toEqual(['updateProducts', 'manageTax', 'registerPurchases'])
  })
})
