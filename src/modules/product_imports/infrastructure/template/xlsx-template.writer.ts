import * as XLSX from 'xlsx'

import {
 BARCODE_COLUMN, TEMPLATE_COLUMNS, type TemplateWorkbook
} from '../../application/import-template'

export const TEMPLATE_SHEETS = { products: 'Productos', options: 'Opciones', instructions: 'Instrucciones' } as const
/** Filas de la columna de código de barras que salen ya con formato TEXTO (los ceros iniciales no se pierden). */
export const BARCODE_TEXT_ROWS = 2000

/** Columnas de «Productos» con lista desplegable y la columna de «Opciones» que la alimenta. */
const LISTS = [{ key: 'category', options: 0 }, { key: 'supplier', options: 1 }, { key: 'taxCode', options: 2 }, { key: 'purchaseTaxCode', options: 2 }] as const
/** Elementos que el esquema de una hoja exige DESPUÉS de `dataValidations` (CT_Worksheet): el bloque va antes del primero. */
const AFTER_VALIDATIONS = [
  'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches', 'ignoredErrors',
  'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst'
]

export const PRODUCTS_SHEET_PATH = '/xl/worksheets/sheet1.xml'

/**
 * Listas desplegables sin dependencia nueva: `xlsx` no escribe validaciones de datos, pero trae `XLSX.CFB`, que lee
 * y escribe el ZIP del libro. Se inserta `<dataValidations>` en el XML de la primera hoja, en la posición que exige
 * el esquema. `showErrorMessage="0"`: se puede escribir un valor nuevo. Si la hoja no tiene la forma esperada se
 * devuelve el libro tal cual (sin listas, pero válido).
 */
export function addDropdowns (file: Buffer, lists: ReadonlyArray<{ column: number, lastRow: number, formula: string }>): Buffer {
  const zip = XLSX.CFB.read(file, { type: 'buffer' })
  const entry = XLSX.CFB.find(zip, PRODUCTS_SHEET_PATH)
  const xml = entry?.content ? Buffer.from(entry.content as Uint8Array).toString('utf8') : ''
  const body = xml.indexOf('</sheetData>')

  if (body < 0 || xml.includes('<dataValidations')) return file
  const validations = lists.map(({ column, lastRow, formula }) => {
    const letter = XLSX.utils.encode_col(column)

    return `<dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="0" sqref="${letter}2:${letter}${lastRow}"><formula1>${formula}</formula1></dataValidation>`
  })
  const candidates = [...AFTER_VALIDATIONS.map(tag => xml.indexOf(`<${tag}`, body)), xml.indexOf('</worksheet>', body)].filter(index => index >= 0)

  if (candidates.length === 0) return file
  const at = Math.min(...candidates)

  XLSX.CFB.utils.cfb_add(zip, PRODUCTS_SHEET_PATH, Buffer.from(`${xml.slice(0, at)}<dataValidations count="${validations.length}">${validations.join('')}</dataValidations>${xml.slice(at)}`, 'utf8'))

  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip' }) as Buffer
}

/** Listas de «Productos», apuntando a los rangos de «Opciones». */
const withDropdowns = (file: Buffer, workbook: TemplateWorkbook): Buffer => addDropdowns(file, LISTS.map(list => {
  const source = XLSX.utils.encode_col(list.options)
  const last = 1 + Math.max(1, workbook.options.slice(1).filter(row => (row[list.options] ?? '') !== '').length)

  return {
    column: TEMPLATE_COLUMNS.findIndex(candidate => candidate.key === list.key), lastRow: BARCODE_TEXT_ROWS + 1,
    formula: [TEMPLATE_SHEETS.options, '!$', source, '$2:$', source, '$', String(last)].join('')
  }
}))

/**
 * Plantilla .xlsx con `xlsx`: hoja «Productos» con listas desplegables de categoría, proveedor e impuesto (ver
 * `withDropdowns`), hoja «Opciones» y hoja «Instrucciones». La librería no escribe colores de celda: lo obligatorio
 * se marca con `*` en el título.
 */
export function writeTemplateXlsx (workbook: TemplateWorkbook): Buffer {
  const book = XLSX.utils.book_new()
  const products = XLSX.utils.aoa_to_sheet(workbook.products)

  products['!cols'] = workbook.widths.map(wch => ({ wch }))
  for (let row = 1; row <= BARCODE_TEXT_ROWS; row += 1) {
    const address = XLSX.utils.encode_cell({ r: row, c: BARCODE_COLUMN })
    const cell = products[address] as XLSX.CellObject | undefined

    products[address] = { t: 's', v: cell ? String(cell.v ?? '') : '', z: '@' }
  }
  products['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: BARCODE_TEXT_ROWS, c: workbook.widths.length - 1 } })
  XLSX.utils.book_append_sheet(book, products, TEMPLATE_SHEETS.products)

  const options = XLSX.utils.aoa_to_sheet(workbook.options)

  options['!cols'] = [{ wch: 32 }, { wch: 36 }, { wch: 32 }]
  XLSX.utils.book_append_sheet(book, options, TEMPLATE_SHEETS.options)

  const instructions = XLSX.utils.aoa_to_sheet(workbook.instructions)

  instructions['!cols'] = [{ wch: 30 }, { wch: 110 }]
  XLSX.utils.book_append_sheet(book, instructions, TEMPLATE_SHEETS.instructions)

  return withDropdowns(XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer, workbook)
}
