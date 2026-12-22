/** @jest-environment node */
import * as xlsx from 'xlsx'

import { ReportExportService } from '../application/export/report-export.service'
import { validateExportRequest } from '../application/report-request.validation'
import { ReportTable } from '../domain/types'
import { combineSalesByProductRows } from '../infrastructure/data/report-data.helpers'
import { ReportDataService } from '../infrastructure/data/report-data.service'
import { XlsxExportService } from '../infrastructure/export/xlsx-export.service'

/**
 * Regresiones del rediseño de exportaciones: identificadores únicos, lectura real de los
 * archivos generados (números, no texto), precisión monetaria y reutilización del ranking
 * de productos dentro de una misma solicitud.
 */
const money: ReportTable = {
  reportId: 'sales.byPaymentMethod',
  name: 'Ventas por método de pago',
  summary: [{ label: 'Periodo', value: '2026-01-01 – 2026-01-31' }],
  columns: [
    { key: 'method', label: 'Método', type: 'string' },
    { key: 'units', label: 'Unidades', type: 'number' },
    { key: 'amount', label: 'Monto', type: 'currency' },
    { key: 'paid', label: 'Pagado', type: 'boolean' }
  ],
  rows: [
    { method: 'Efectivo', units: 3, amount: 1234567.89, paid: true },
    { method: 'Devolución', units: -1, amount: -45000.5, paid: false },
    { method: '=HYPERLINK("x")', units: 0, amount: 0.1 + 0.2, paid: true },
    { method: 'Sin monto', units: null, amount: null, paid: null }
  ],
  note: 'Montos aplicados.'
}
const readSheet = (buffer: Buffer) => {
  const book = xlsx.read(buffer, { type: 'buffer', cellNF: true, cellStyles: true })

  return book.Sheets[book.SheetNames[0]]
}

describe('validación de la solicitud', () => {
  it('envía cada reporte una sola vez aunque llegue repetido', () => {
    const out = validateExportRequest({
      reportIds: ['sales.summary', 'sales.byDay', 'sales.summary', 'sales.byDay'],
      format: 'XLSX',
      startDate: '2026-01-01',
      endDate: '2026-01-31'
    } as never)

    expect(out.reportIds).toEqual(['sales.summary', 'sales.byDay'])
  })
})

describe('lectura real del XLSX', () => {
  const sheet = readSheet(new XlsxExportService().render([money]))

  // Resumen (fila 1), vacía (2), cabecera (3), datos desde la fila 4.
  it('conserva importes positivos y devoluciones negativas como números con formato monetario', () => {
    expect(sheet.C4).toMatchObject({ t: 'n', v: 1234567.89, z: '#,##0.00' })
    expect(sheet.C5).toMatchObject({ t: 'n', v: -45000.5, z: '#,##0.00' })
    expect(sheet.B5).toMatchObject({ t: 'n', v: -1 })
    expect(sheet.B4.z ?? 'General').toBe('General')
  })

  it('no altera el valor almacenado: el redondeo a dos decimales es solo de presentación', () => {
    expect(sheet.C6.v).toBe(0.1 + 0.2)
    expect(xlsx.utils.format_cell(sheet.C6)).toBe('0.30')
    expect(xlsx.utils.format_cell(sheet.C4)).toBe('1,234,567.89')
  })

  it('neutraliza fórmulas, traduce booleanos y deja vacíos los nulos', () => {
    expect(String(sheet.A6.v).startsWith('=')).toBe(false)
    expect(sheet.D4.v).toBe('Sí')
    expect(sheet.D5.v).toBe('No')
    expect(sheet.C7?.v ?? '').toBe('')
  })

  it('ubica la nota tras una fila vacía, fija la cabecera y limita el ancho', () => {
    expect(sheet.A9.v).toBe('Nota: Montos aplicados.')
    expect(sheet['!cols']?.every(col => (col.wch ?? 0) <= 40)).toBe(true)
  })

  it('dimensiona las columnas de montos según el texto con separadores y dos decimales', () => {
    const shown = [xlsx.utils.format_cell(sheet.C4), xlsx.utils.format_cell(sheet.C5)]

    expect(shown).toEqual(['1,234,567.89', '-45,000.50'])
    expect(sheet['!cols']?.[2]?.wch).toBe(Math.max(...shown.map(text => text.length)) + 2)
  })

  it('deja vacío un monto no numérico (no lo convierte en 0) y avisa una vez por columna', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const rows = [
      { method: 'Texto', units: 1, amount: 'abc', paid: true },
      { method: 'Cadena', units: 2, amount: '123.45', paid: true },
      { method: 'Otro', units: 3, amount: 'n/a', paid: true }
    ]
    const odd = readSheet(new XlsxExportService().render([{ ...money, summary: undefined, note: undefined, rows } as never]))

    expect(odd.C2?.v ?? '').toBe('')
    expect(odd.C3).toMatchObject({ t: 'n', v: 123.45, z: '#,##0.00' })
    expect(odd.C4?.v ?? '').toBe('')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('2 valor(es) no numérico(s) en la columna amount')
    warn.mockRestore()
  })

  it('escribe por lotes sin perder ni desordenar filas', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ method: `M${i}`, units: i, amount: i / 100, paid: i % 2 === 0 }))
    const big = readSheet(new XlsxExportService().render([{ ...money, summary: undefined, note: undefined, rows }]))
    const data = xlsx.utils.sheet_to_json<Record<string, unknown>>(big)

    expect(data).toHaveLength(5000)
    expect(data[4096]).toEqual({ Método: 'M4096', Unidades: 4096, Monto: 40.96, Pagado: 'Sí' })
    expect(data.reduce((sum, row) => sum + Number(row.Monto), 0)).toBeCloseTo(rows.reduce((s, r) => s + r.amount, 0), 6)
  })
})

describe('lectura real del CSV', () => {
  it('exporta números sin separadores y conserva el signo de las devoluciones', () => {
    const file = new ReportExportService().generate({
      format: 'CSV',
      tables: [money],
      meta: { startDate: '2026-01-01', endDate: '2026-01-31', storeId: 's1', timezone: 'America/Bogota' }
    })
    const text = file.content.toString('utf8')

    expect(text).toContain('1234567.89')
    expect(text).toContain('-45000.5')
    expect(text).not.toMatch(/^=HYPERLINK/m)
  })
})

describe('ranking de productos compartido', () => {
  afterEach(() => jest.restoreAllMocks())

  it('ordena los empates de forma estable para que el top coincida con el listado completo', () => {
    const products = [
      { product: 'B', units: 2, total: 10 },
      { product: 'A', units: 2, total: 10 },
      { product: 'C', units: 2, total: 30 }
    ]
    const all = combineSalesByProductRows(products, [])

    expect(all.map(row => row.product)).toEqual(['C', 'A', 'B'])
    expect(combineSalesByProductRows([...products].reverse(), [], 2)).toEqual(all.slice(0, 2))
  })

  it('consulta una vez cuando se piden ventas por producto y más vendidos juntos', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ type: 'Producto', product: `P${i}`, parent: '', units: 30 - i, total: 1000 - i }))
    const build = jest.spyOn(ReportDataService.prototype, 'build').mockImplementation(async (id: string) => ({
      reportId: id, name: id, columns: [], rows: id === 'sales.byProduct' ? rows : [{ id }]
    }))
    const service = new ReportDataService('tenant_test')
    const out: ReportTable[] = []

    for await (const table of service.buildSelection(['sales.topProducts', 'sales.summary', 'sales.byProduct'], '2026-01-01', '2026-01-31', 'America/Bogota')) {
      out.push(table)
    }
    expect(build.mock.calls.map(call => call[0])).toEqual(['sales.byProduct', 'sales.summary'])
    expect(out.map(table => table.reportId)).toEqual(['sales.topProducts', 'sales.summary', 'sales.byProduct'])
    expect(out[0].rows).toEqual(rows.slice(0, 25))
    expect(out[0].name).toBe('Productos más vendidos')
    expect(out[2].rows).toHaveLength(30)
  })

  it('sin ambos reportes no comparte nada', async () => {
    const build = jest.spyOn(ReportDataService.prototype, 'build').mockImplementation(async (id: string) => ({
      reportId: id, name: id, columns: [], rows: []
    }))
    const service = new ReportDataService('tenant_test')

    for await (const _ of service.buildSelection(['sales.topProducts'], '2026-01-01', '2026-01-31', 'America/Bogota')) { /* drain */ }
    expect(build.mock.calls.map(call => call[0])).toEqual(['sales.topProducts'])
  })
})
