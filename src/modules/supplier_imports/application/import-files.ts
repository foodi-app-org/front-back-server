import {
 csvCell, neutralize, REQUIRED_MARK
} from '@modules/product_imports/application/import-template'

import { shortPlaceName } from '../domain/evaluate-row'
import {
 type ImportAction, type JobStatus, type MunicipalityOption, type RawField, type RowState
} from '../domain/supplier-import'
import type { ImportJobRecord, ImportRowRecord } from './supplier-import.service'

/** Lo que el trabajo hizo realmente. */
export interface ImportReport { created: number, updated: number, restored: number, skipped: number, failed: number, durationMs: number | null }

/** Cuenta lo que cada fila DONE dejó registrado (`result`), no lo planeado. */
export function buildImportReport (job: Pick<ImportJobRecord, 'startedAt'>, rows: readonly ImportRowRecord[], finishedAt: Date): ImportReport {
  const done = rows.filter(row => row.evaluation.state === 'DONE')
  const inState = (state: RowState): number => rows.filter(row => row.evaluation.state === state).length

  return {
    created: done.filter(row => row.result?.created).length,
    updated: done.filter(row => row.result?.updated).length,
    restored: done.filter(row => row.result?.restored).length,
    skipped: inState('SKIPPED'),
    failed: inState('FAILED'),
    durationMs: job.startedAt === null ? null : Math.max(0, finishedAt.getTime() - job.startedAt.getTime())
  }
}

interface TemplateColumn { key: RawField, header: string, required?: true, width: number, help: string, example: string }
const FLAG_HELP = 'Sí o No, como aparece en el RUT.'

export const TEMPLATE_COLUMNS: readonly TemplateColumn[] = [
  { key: 'docType', header: 'Tipo de documento', required: true, width: 20, help: 'NIT, CC, CE, TI, PAS, PEP, PPT, DIE o NIT_EXT.', example: 'NIT' },
  { key: 'docNumber', header: 'Número de documento', required: true, width: 24, help: 'Con o sin puntos. El NIT puede llevar su dígito de verificación: 900373115-3.', example: '800197268-4' },
  { key: 'name', header: 'Nombre o razón social', required: true, width: 36, help: 'Como aparece en el RUT o en la factura.', example: 'Distribuidora Andina S.A.S.' },
  { key: 'tradeName', header: 'Nombre comercial', width: 28, help: 'Con el que lo reconoces. Opcional.', example: 'Andina' },
  { key: 'kind', header: 'Tipo de persona', width: 18, help: 'Natural o Jurídica. Vacío: se deduce del documento.', example: 'Jurídica' },
  { key: 'contactName', header: 'Contacto', width: 26, help: 'Persona con la que hablas.', example: 'Laura Pérez' },
  { key: 'phone', header: 'Teléfono', width: 18, help: 'Un solo número.', example: '3001234567' },
  { key: 'email', header: 'Correo', width: 30, help: 'Un solo correo.', example: 'ventas@andina.com' },
  { key: 'address', header: 'Dirección', width: 32, help: '', example: 'Calle 10 # 20-30' },
  { key: 'municipality', header: 'Municipio', width: 34, help: 'Elígelo de la lista o escribe su nombre o código DIVIPOLA. Si hay varios con ese nombre, eliges al revisar.', example: 'Medellin, Antioquia' },
  { key: 'department', header: 'Departamento', width: 20, help: 'En el Excel se llena solo al elegir el municipio. También puedes escribirlo.', example: 'Antioquia' },
  { key: 'paymentTermDays', header: 'Plazo de pago (días)', width: 20, help: 'De 0 a 365. Contado: 0 o vacío.', example: '30' },
  { key: 'vatResponsible', header: 'Responsable de IVA', width: 20, help: `${FLAG_HELP} Con No, no podrás registrar IVA en sus facturas.`, example: 'Sí' },
  { key: 'incResponsible', header: 'Responsable de INC', width: 20, help: FLAG_HELP, example: 'No' },
  { key: 'largeTaxpayer', header: 'Gran contribuyente', width: 20, help: FLAG_HELP, example: 'No' },
  { key: 'selfWithholder', header: 'Autorretenedor', width: 18, help: FLAG_HELP, example: 'No' },
  { key: 'simpleRegime', header: 'Régimen SIMPLE', width: 18, help: FLAG_HELP, example: 'No' },
  { key: 'invoicingObligation', header: 'Obligado a facturar', width: 20, help: FLAG_HELP, example: 'Sí' },
  { key: 'notes', header: 'Notas', width: 32, help: '', example: '' }
]
const titles = (): string[] => TEMPLATE_COLUMNS.map(column => `${column.header}${column.required ? REQUIRED_MARK : ''}`)
const BOGOTA_CODE = '11001'

/** Municipios de la lista desplegable, «Medellin, Antioquia», con su departamento. Bogotá va una vez, sin sus localidades. */
export const placeOptions = (places: readonly MunicipalityOption[]): string[][] => places
  .filter(({ code }) => code === BOGOTA_CODE || !code.startsWith('11'))
  .map(({ code, name, department }) => [code === BOGOTA_CODE ? 'Bogotá, D.C.' : `${shortPlaceName(name)}, ${department}`, department])
  .sort(([a], [b]) => a.localeCompare(b, 'es'))

export const templateSheets = (places: readonly MunicipalityOption[]): { suppliers: string[][], options: string[][], instructions: string[][] } => ({
  // Sin fila de ejemplo: se importaría como un proveedor real. El ejemplo va en «Instrucciones».
  suppliers: [titles()],
  options: [['Municipio', 'Departamento'], ...placeOptions(places)],
  instructions: [
    ['Cómo llenar la plantilla'],
    [`1. Escribe un proveedor por fila en la hoja «Proveedores», desde la fila 2. Las columnas con${REQUIRED_MARK} son obligatorias.`],
    ['2. Si un proveedor ya existe, al revisar eliges si lo actualizas. Una celda vacía no borra lo que ya tienes guardado.'],
    ['3. Las responsabilidades tributarias solo se usan en los proveedores nuevos.'],
    ['4. En «Municipio» elige de la lista; el departamento se llena solo. Según tu versión de Excel, también puedes escribir las primeras letras para buscar.'],
    ['5. Nada se guarda hasta que confirmes.'],
    [''],
    ['Columna', 'Qué escribir', 'Ejemplo'],
    ...TEMPLATE_COLUMNS.map((column, index) => [titles()[index], column.help, column.example])
  ]
})

const STATUS_LABEL: Readonly<Record<JobStatus, string>> = {
  PENDING: 'Borrador', VALIDATING: 'Validando', QUEUED: 'En cola', PROCESSING: 'Procesando', COMPLETED: 'Completada', COMPLETED_WITH_ERRORS: 'Completada con errores', CANCELLED: 'Cancelada', FAILED: 'Fallida'
}
const ROW_LABEL: Readonly<Record<RowState, string>> = { READY: 'Pendiente', BLOCKED: 'Con errores', NEEDS_DECISION: 'Sin decidir', SKIPPED: 'Omitida', DONE: 'Guardada', FAILED: 'Fallida' }
const ACTION_LABEL: Readonly<Record<ImportAction, string>> = { CREATE: 'Crear', UPDATE: 'Actualizar', SKIP: 'Omitir' }
/** Toda celda exportada sale neutralizada contra fórmulas y con el entrecomillado de CSV; BOM y `;` para Excel en español. */
const line = (cells: ReadonlyArray<string | number | null>): string => cells.map(cell => csvCell(neutralize(cell === null ? '' : String(cell)))).join(';')
const csv = (lines: readonly string[]): string => `\ufeff${lines.join('\r\n')}\r\n`

export const templateCsv = (): string => csv([line(titles())])

export function reportCsv (job: Pick<ImportJobRecord, 'fileName' | 'status' | 'totalRows' | 'report'>, rows: readonly ImportRowRecord[]): string {
  const { report } = job

  return csv([
    line(['Archivo', job.fileName]), line(['Estado', STATUS_LABEL[job.status]]), line(['Filas', job.totalRows]),
    ...(report === null ? [] : [line(['Creados', report.created]), line(['Actualizados', report.updated]), line(['Restaurados', report.restored]), line(['Omitidos', report.skipped]), line(['Fallidos', report.failed])]),
    '',
    line(['Fila', 'Tipo de documento', 'Número de documento', 'Nombre', 'Acción', 'Estado', 'Motivo']),
    ...rows.map(({ rowNumber, raw, evaluation, error }) => line([
      rowNumber, evaluation.values.docType ?? raw.docType, evaluation.values.docNumber ?? raw.docNumber, raw.name ?? evaluation.match?.name ?? null, ACTION_LABEL[evaluation.action], ROW_LABEL[evaluation.state], error
    ]))
  ])
}

/** Filas fallidas con las columnas de la plantilla y el motivo: se corrigen y se vuelven a importar tal cual. */
export const failedRowsCsv = (rows: readonly ImportRowRecord[]): string => csv([
  line([...titles(), 'Dígito de verificación', 'Motivo']),
  ...rows.map(row => line([...TEMPLATE_COLUMNS.map(({ key }) => row.raw[key]), row.raw.dv, row.error]))
])
