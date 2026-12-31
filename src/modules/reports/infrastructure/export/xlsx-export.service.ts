import xlsx from 'xlsx'

import { ReportTable } from '../../domain/types'

/** Mirrors the '#,##0.00' cell format so column widths fit the displayed amount. */
const CURRENCY_WIDTH_FORMAT = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/**
 * Sanitizes an Excel sheet name: strips invalid characters and clamps to the
 * 31-char limit. Falls back to a generic name when empty.
 *
 * @param name - Desired sheet name.
 * @param index - Position used to disambiguate collisions.
 * @returns A valid, unique-ish sheet name.
 */
const safeSheetName = (name: string, index: number): string => {
  const cleaned = (name || `Hoja ${index + 1}`).replace(/[\\/?*[\]:]/g, ' ').trim()
  const clamped = cleaned.slice(0, 28)

  return clamped || `Hoja ${index + 1}`
}
/**
 * Neutralizes formula injection for string cells in Excel.
 */
const neutralize = (value: string): string =>
  /^[=+\-@\t\r]/.test(value) ? `'${value}` : value

/**
 * Service that renders report tables into an Excel workbook. One sheet per
 * report, with typed cells (numbers/currency stay numeric), frozen header row,
 * an autofilter and reasonable column widths.
 */
export class XlsxExportService {
  /**
   * Builds an `.xlsx` workbook buffer from one or more report tables.
   *
   * @param tables - Report tables, each rendered as its own sheet.
   * @returns The workbook as a Buffer.
   */
  render(tables: ReportTable[]): Buffer {
    const workbook = xlsx.utils.book_new()
    const usedNames = new Set<string>()

    tables.forEach((table, index) => {
      const aoa: Array<Array<string | number | boolean | null>> = []

      if (table.summary?.length) {
        for (const s of table.summary) {
          aoa.push([s.label, s.value])
        }
        aoa.push([])
      }

      const headerRowIndex = aoa.length

      aoa.push(table.columns.map((c) => c.label))

      // Dense worksheets avoid allocating an address string for every cell.
      // Append bounded batches so the complete rows array is not duplicated as an AoA.
      // xlsx 0.18.5 supports `dense` at runtime but AOA2SheetOpts does not declare it.
      const denseOptions: xlsx.AOA2SheetOpts & { dense: boolean } = { dense: true }
      const sheet = xlsx.utils.aoa_to_sheet(aoa, denseOptions)
      // 0.18.x stores dense rows on the sheet itself; 0.19+ moved them to `!data`.
      const denseRows = ((sheet as unknown as { '!data'?: xlsx.CellObject[][] })['!data'] ??
        (sheet as unknown as xlsx.CellObject[][]))
      const widths = table.columns.map(column => column.label.length)
      const currencyColumns = table.columns.flatMap((column, index) => column.type === 'currency' ? [index] : [])
      const invalidNumbers = new Map<string, number>()
      const batchSize = 2048

      for (let offset = 0; offset < table.rows.length; offset += batchSize) {
        const batch = table.rows.slice(offset, offset + batchSize).map(row => table.columns.map((column, index) => {
          const raw = row[column.key]

          if (raw === null || raw === undefined) return ''
          if (column.type === 'number' || column.type === 'currency') {
            const value = Number(raw)

            // A non-numeric amount is left blank: writing 0 would alter the figure silently.
            if (!Number.isFinite(value)) {
              invalidNumbers.set(column.key, (invalidNumbers.get(column.key) ?? 0) + 1)

              return ''
            }

            // Currency cells render with '#,##0.00': measure the displayed text, not the raw value.
            const shown = column.type === 'currency' ? CURRENCY_WIDTH_FORMAT.format(value) : String(raw)

            widths[index] = Math.max(widths[index], shown.length)

            return value
          }

          widths[index] = Math.max(widths[index], String(raw).length)
          if (column.type === 'boolean') return raw ? 'Sí' : 'No'

          return neutralize(String(raw))
        }))
        const rowStart = headerRowIndex + 1 + offset

        xlsx.utils.sheet_add_aoa(sheet, batch, { origin: { r: rowStart, c: 0 } })
        for (let row = rowStart; row < rowStart + batch.length; row++) {
          for (const column of currencyColumns) {
            const cell = denseRows[row]?.[column]

            if (cell?.t === 'n') cell.z = '#,##0.00'
          }
        }
      }

      for (const [columnKey, count] of invalidNumbers) {
        console.warn(`[reports] ${table.reportId}: ${count} valor(es) no numérico(s) en la columna ${columnKey}; celdas vacías.`)
      }

      if (table.note) {
        xlsx.utils.sheet_add_aoa(sheet, [[`Nota: ${table.note}`]], { origin: { r: headerRowIndex + table.rows.length + 2, c: 0 } })
      }

      sheet['!cols'] = widths.map(width => ({ wch: Math.min(width + 2, 40) }))

      // Freeze the header row and enable autofilter over the data block.
      sheet['!freeze'] = { xSplit: 0, ySplit: headerRowIndex + 1 }
      const ref = sheet['!ref']

      if (ref) {
        sheet['!autofilter'] = { ref }
      }

      let name = safeSheetName(table.name, index)
      let suffix = 1

      while (usedNames.has(name)) {
        name = `${safeSheetName(table.name, index).slice(0, 25)} ${++suffix}`
      }
      usedNames.add(name)

      xlsx.utils.book_append_sheet(workbook, sheet, name)
    })

    return xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer
  }
}
