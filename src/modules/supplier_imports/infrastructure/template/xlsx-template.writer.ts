import * as XLSX from 'xlsx'

import { addDropdowns } from '@modules/product_imports/infrastructure/template/xlsx-template.writer'

import { TEMPLATE_COLUMNS, templateSheets } from '../../application/import-files'
import { FLAG_FIELDS, MAX_ROWS_PER_JOB } from '../../domain/supplier-import'

/** Filas que salen con formato TEXTO en documento y teléfono: Excel no les quita ceros ni los pasa a notación científica. */
const TEXT_ROWS = 2000
const columnOf = (key: string): number => TEMPLATE_COLUMNS.findIndex(column => column.key === key)
const list = (values: readonly string[]): string => `"${values.join(',')}"`

/** Plantilla .xlsx: hoja «Proveedores» con listas en tipo de documento, tipo de persona y respuestas Sí/No, e «Instrucciones». */
export function writeTemplateXlsx (): Buffer {
  const sheets = templateSheets()
  const book = XLSX.utils.book_new()
  const suppliers = XLSX.utils.aoa_to_sheet(sheets.suppliers)

  suppliers['!cols'] = TEMPLATE_COLUMNS.map(({ width }) => ({ wch: width }))
  for (const column of ['docNumber', 'phone'].map(columnOf)) {
    for (let row = 1; row <= TEXT_ROWS; row += 1) suppliers[XLSX.utils.encode_cell({ r: row, c: column })] = { t: 's', v: '', z: '@' }
  }
  suppliers['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: TEXT_ROWS, c: TEMPLATE_COLUMNS.length - 1 } })
  XLSX.utils.book_append_sheet(book, suppliers, 'Proveedores')

  const instructions = XLSX.utils.aoa_to_sheet(sheets.instructions)

  instructions['!cols'] = [{ wch: 30 }, { wch: 90 }, { wch: 32 }]
  XLSX.utils.book_append_sheet(book, instructions, 'Instrucciones')

  const lastRow = MAX_ROWS_PER_JOB + 1

  return addDropdowns(XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer, [
    { column: columnOf('docType'), lastRow, formula: list(['NIT', 'CC', 'CE', 'TI', 'PAS', 'PEP', 'PPT', 'DIE', 'NIT_EXT']) },
    { column: columnOf('kind'), lastRow, formula: list(['Natural', 'Jurídica']) },
    ...FLAG_FIELDS.map(field => ({ column: columnOf(field), lastRow, formula: list(['Sí', 'No']) }))
  ])
}
