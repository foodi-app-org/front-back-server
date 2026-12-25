import type { FiscalEnvironment } from '../../domain/fiscal-document'
import type { FiscalGateway, ServiceReply } from '../../domain/ports'

/**
 * DIAN simulada para desarrollar la interfaz sin credenciales de habilitación. Tres condiciones, todas necesarias:
 *  - el módulo corre desde su fuente TypeScript: una aplicación compilada (`build/`, instalador) ejecuta `.js` y no la activa;
 *  - `POS_FISCAL_SIMULATOR` pide un resultado de forma explícita;
 *  - el documento es de habilitación (TEST). En producción se usa siempre la DIAN.
 */
export type SimulatedOutcome = 'accept' | 'reject' | 'down'
const OUTCOMES: readonly string[] = ['accept', 'reject', 'down'] satisfies SimulatedOutcome[]
const MARK = 'Respuesta simulada en desarrollo: no proviene de la DIAN'

export const simulatedOutcome = (environment: FiscalEnvironment, file = __filename, requested = process.env.POS_FISCAL_SIMULATOR): SimulatedOutcome | null =>
  environment === 'TEST' && file.endsWith('.ts') && OUTCOMES.includes(requested ?? '') ? requested as SimulatedOutcome : null

export const simulatorActive = (environment: FiscalEnvironment): boolean => simulatedOutcome(environment) !== null

/** Lo mínimo que necesita la entrega al cliente, con la marca dentro del propio XML. */
const simulatedResponse = (now = new Date()): string => {
  const local = new Date(now.getTime() - 5 * 3_600_000).toISOString()

  return '<?xml version="1.0" encoding="UTF-8"?><ApplicationResponse xmlns="urn:oasis:names:specification:ubl:schema:xsd:ApplicationResponse-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
    `<cbc:IssueDate>${local.slice(0, 10)}</cbc:IssueDate><cbc:IssueTime>${local.slice(11, 19)}-05:00</cbc:IssueTime><cbc:Note>${MARK}</cbc:Note>` +
    '<cac:DocumentResponse><cac:Response><cbc:ResponseCode>02</cbc:ResponseCode></cac:Response></cac:DocumentResponse></ApplicationResponse>'
}
const REPLIES: Readonly<Record<SimulatedOutcome, ServiceReply>> = {
  accept: { outcome: { kind: 'ACCEPTED' }, statusCode: '00', messages: [MARK], applicationResponse: null, trackId: null },
  reject: { outcome: { kind: 'REJECTED' }, statusCode: '99', messages: ['Regla: FAK24, Rechazo: el DV del NIT del cliente no es correcto', MARK], applicationResponse: null, trackId: null },
  down: { outcome: { kind: 'SERVICE_FAILURE' }, statusCode: '503', messages: ['Servicio no disponible', MARK], applicationResponse: null, trackId: null }
}

export function developmentGateway (environment: FiscalEnvironment): FiscalGateway | null {
  const outcome = simulatedOutcome(environment)

  if (!outcome) return null
  const answer = async (): Promise<ServiceReply> => outcome === 'accept' ? { ...REPLIES.accept, applicationResponse: simulatedResponse() } : REPLIES[outcome]

  return { send: answer, status: answer, sendTestSet: answer, statusZip: answer }
}
