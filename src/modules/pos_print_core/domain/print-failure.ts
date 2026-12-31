/** Why a document did not come out, in terms of what the person can check. */
export type PrintFailure = 'NO_PRINTER' | 'PRINTER_UNAVAILABLE' | 'SERVICE_OFF' | 'UNCERTAIN' | 'UNKNOWN'

/** No technical detail: it stays in the server log. */
export const PRINT_FAILURE_MESSAGES: Record<PrintFailure, string> = {
  NO_PRINTER: 'No hay una impresora configurada. Conecta una y elígela en Configuración › Impresoras. La venta quedó guardada.',
  PRINTER_UNAVAILABLE: 'La impresora no está disponible. Revisa que esté encendida, conectada, con papel y sin la cola en pausa. La venta quedó guardada.',
  SERVICE_OFF: 'El servicio de impresión no está activo. Cierra y vuelve a abrir la aplicación en el equipo principal. La venta quedó guardada.',
  UNCERTAIN: 'La impresora dejó de responder y no sabemos si el comprobante salió. Míralo antes de imprimir de nuevo.',
  UNKNOWN: 'No se pudo imprimir y no conocemos la causa. Haz una impresión de prueba en Configuración › Impresoras; si también falla, escribe a soporte. La venta quedó guardada.'
}

const SERVICE_CODES: ReadonlySet<string> = new Set(['PRINT_MANAGER_UNAVAILABLE'])
const PRINTER_CODES: ReadonlySet<string> = new Set([
  'PRINTER_NOT_FOUND', 'PRINTER_OFFLINE', 'PRINTER_STOPPED', 'PAPER_OUT', 'QUEUE_FULL', 'DISCOVERY_FAILED',
  'DRIVER_UNAVAILABLE', 'TCP_CONNECT_TIMEOUT', 'TCP_CLOSED', 'TCP_FAILED'
])

/** Reads the code of the print manager's PrintError; anything else is unknown. */
export const printFailureOf = (error: unknown): PrintFailure => {
  const { code, uncertain } = (error ?? {}) as { code?: unknown, uncertain?: unknown }

  if (uncertain === true) return 'UNCERTAIN'
  if (typeof code !== 'string') return 'UNKNOWN'

  return SERVICE_CODES.has(code) ? 'SERVICE_OFF' : PRINTER_CODES.has(code) ? 'PRINTER_UNAVAILABLE' : 'UNKNOWN'
}
