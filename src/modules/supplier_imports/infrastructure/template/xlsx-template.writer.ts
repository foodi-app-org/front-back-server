import { addDropdowns } from '@modules/product_imports/infrastructure/template/xlsx-template.writer'
import * as XLSX from 'xlsx'

import { TEMPLATE_COLUMNS, templateSheets } from '../../application/import-files'
import {
 FLAG_FIELDS, MAX_ROWS_PER_JOB, type MunicipalityOption
} from '../../domain/supplier-import'

/** Filas preparadas: fórmula del departamento y formato TEXTO en documento y teléfono (Excel no les quita ceros ni los pasa a notación científica). */
const TEXT_ROWS = 2000
const columnOf = (key: string): number => TEMPLATE_COLUMNS.findIndex(column => column.key === key)
const list = (values: readonly string[]): string => `"${values.join(',')}"`
/** Departamento del municipio elegido en la lista, o del nombre escrito si solo hay uno así. Con homónimos queda vacío. */
const departmentFormula = (cell: string, last: number): string => {
  const [names, departments] = ['A', 'B'].map(column => `Opciones!$${column}$2:$${column}$${last}`)

  return `IF(${cell}="","",IFERROR(INDEX(${departments},MATCH(${cell},${names},0)),IFERROR(IF(COUNTIF(${names},${cell}&", *")=1,INDEX(${departments},MATCH(${cell}&", *",${names},0)),""),"")))`
}

/** Plantilla .xlsx: «Proveedores» con listas (documento, persona, municipio y Sí/No), «Opciones» con los municipios e «Instrucciones». */
export function writeTemplateXlsx (places: readonly MunicipalityOption[]): Buffer {
  const sheets = templateSheets(places)
  const lastOption = sheets.options.length
  const book = XLSX.utils.book_new()
  const suppliers = XLSX.utils.aoa_to_sheet(sheets.suppliers)

  suppliers['!cols'] = TEMPLATE_COLUMNS.map(({ width }) => ({ wch: width }))
  for (const column of ['docNumber', 'phone'].map(columnOf)) {
    for (let row = 1; row <= TEXT_ROWS; row += 1) suppliers[XLSX.utils.encode_cell({ r: row, c: column })] = { t: 's', v: '', z: '@' }
  }
  if (lastOption > 1) {
    const municipality = columnOf('municipality')

    for (let row = 1; row <= TEXT_ROWS; row += 1) suppliers[XLSX.utils.encode_cell({ r: row, c: columnOf('department') })] = { t: 's', v: '', f: departmentFormula(XLSX.utils.encode_cell({ r: row, c: municipality }), lastOption) }
  }
  suppliers['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: TEXT_ROWS, c: TEMPLATE_COLUMNS.length - 1 } })
  XLSX.utils.book_append_sheet(book, suppliers, 'Proveedores')

  const options = XLSX.utils.aoa_to_sheet(sheets.options)

  options['!cols'] = [{ wch: 44 }, { wch: 28 }]
  XLSX.utils.book_append_sheet(book, options, 'Opciones')

  const instructions = XLSX.utils.aoa_to_sheet(sheets.instructions)

  instructions['!cols'] = [{ wch: 30 }, { wch: 90 }, { wch: 32 }]
  XLSX.utils.book_append_sheet(book, instructions, 'Instrucciones')

  const lastRow = MAX_ROWS_PER_JOB + 1

  return addDropdowns(XLSX.write(book, { bookType: 'xlsx', type: 'buffer' }) as Buffer, [
    { column: columnOf('docType'), lastRow, formula: list(['NIT', 'CC', 'CE', 'TI', 'PAS', 'PEP', 'PPT', 'DIE', 'NIT_EXT']) },
    { column: columnOf('kind'), lastRow, formula: list(['Natural', 'Jurídica']) },
    ...(lastOption > 1 ? [{ column: columnOf('municipality'), lastRow, formula: `Opciones!$A$2:$A$${lastOption}` }] : []),
    ...FLAG_FIELDS.map(field => ({ column: columnOf(field), lastRow, formula: list(['Sí', 'No']) }))
  ])
}
