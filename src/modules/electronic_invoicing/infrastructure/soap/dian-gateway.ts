import { request } from 'node:https'

import type { FiscalEnvironment } from '../../domain/fiscal-document'
import { type Outcome, REQUEST_TIMEOUT_MS } from '../../domain/lifecycle'
import type { FiscalGateway, ServiceReply } from '../../domain/ports'
import type { SigningIdentity } from '../signature/xades-signer'
import {
 childrenOf, find, readXml, textOf, type XmlElement
} from '../xml/xml-reader'
import { actionOf, soapEnvelope } from './dian-envelope'
import { zipSingle } from './zip'

/** Únicos destinos admitidos: los del WSDL oficial. Ninguna configuración puede cambiarlos. */
export const ENDPOINT: Readonly<Record<FiscalEnvironment, string>> = {
  TEST: 'https://vpfe-hab.dian.gov.co/WcfDianCustomerServices.svc',
  PRODUCTION: 'https://vpfe.dian.gov.co/WcfDianCustomerServices.svc'
}

export interface HttpReply { status: number, body: string }
export type HttpPost = (url: string, body: string, headers: Record<string, string>, timeoutMs: number) => Promise<HttpReply>
/** `sent` distingue lo que no salió del equipo de lo que la DIAN pudo haber recibido. */
export class TransportError extends Error { constructor (readonly sent: boolean, message: string) { super(message); this.name = 'TransportError' } }

const MAX_REPLY = 12 * 1024 * 1024

export const httpsPost: HttpPost = (url, body, headers, timeoutMs) => new Promise((resolve, reject) => {
  let sent = false
  // TLS con la verificación por defecto de Node: nunca se desactiva.
  const call = request(url, { method: 'POST', headers: { ...headers, 'Content-Length': Buffer.byteLength(body) }, minVersion: 'TLSv1.2' }, reply => {
    const chunks: Buffer[] = []
    let size = 0

    reply.on('data', (chunk: Buffer) => { size += chunk.length; if (size > MAX_REPLY) call.destroy(new Error('Respuesta demasiado grande')); else chunks.push(chunk) })
    reply.on('end', () => { clearTimeout(timer); resolve({ status: reply.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }) })
    reply.on('error', fail)
  })
  const fail = (error: Error): void => { clearTimeout(timer); reject(new TransportError(sent, error.message)) }
  const timer = setTimeout(() => call.destroy(new Error('Tiempo de espera agotado')), timeoutMs)

  // Hasta completar TLS no se escribe el cuerpo: un fallo anterior no pudo llegar a la DIAN.
  call.on('socket', socket => { socket.once('secureConnect', () => { sent = true; call.end(body) }); if (!socket.connecting && socket.writable) { sent = true; call.end(body) } })
  call.on('error', fail)
  call.flushHeaders()
})

const local = (outcome: Outcome['kind'], message: string, statusCode: string | null = null): ServiceReply =>
  ({ outcome: { kind: outcome }, statusCode: statusCode?.slice(0, 40) ?? null, messages: [message.slice(0, 500)], applicationResponse: null, trackId: null })
const ALREADY = /Regla:\s*90\b|procesado anteriormente/i

/** Traduce la respuesta a un resultado. HTTP 200 no es validación: solo IsValid=true con código 00 lo es. */
export function interpretReply (result: XmlElement): ServiceReply {
  const messages = childrenOf(find(result, 'ErrorMessage'), 'string').map(item => item.text.trim()).filter(Boolean).slice(0, 100)
  const statusCode = textOf(result, 'StatusCode')?.slice(0, 40) ?? null
  const valid = textOf(result, 'IsValid') === 'true'
  const encoded = textOf(result, 'XmlBase64Bytes')
  const base = {
    statusCode, messages: messages.length ? messages : [textOf(result, 'StatusDescription') ?? ''].filter(Boolean),
    applicationResponse: encoded ? Buffer.from(encoded, 'base64').toString('utf8') : null, trackId: textOf(result, 'XmlDocumentKey')?.slice(0, 120) ?? null
  }

  if (valid && statusCode === '00') return { ...base, outcome: { kind: 'ACCEPTED' } }
  if (statusCode === '66' || statusCode === '90') return { ...base, outcome: { kind: 'NOT_FOUND' } }
  // Ya estaba en la DIAN: el resultado real se consulta por el código único, no se presume.
  if (messages.some(message => ALREADY.test(message))) return { ...base, statusCode: 'DUPLICATE', outcome: { kind: 'SERVICE_FAILURE' } }
  if (statusCode === '99') return { ...base, outcome: { kind: 'REJECTED' } }

  return { ...base, outcome: { kind: 'SERVICE_FAILURE' } }
}

export class DianGateway implements FiscalGateway {
  constructor (private readonly environment: FiscalEnvironment, private readonly identity: SigningIdentity, private readonly post: HttpPost = httpsPost, private readonly now: () => Date = () => new Date()) {}

  private async call (operation: string, parameters: Array<[string, string]>): Promise<XmlElement | ServiceReply> {
    const endpoint = ENDPOINT[this.environment]
    let reply: HttpReply

    try {
      reply = await this.post(endpoint, soapEnvelope(operation, parameters, endpoint, this.identity, this.now()), { 'Content-Type': `application/soap+xml; charset=utf-8; action="${actionOf(operation)}"` }, REQUEST_TIMEOUT_MS)
    } catch (error) {
      return local(error instanceof TransportError && !error.sent ? 'UNREACHABLE' : 'SERVICE_FAILURE', error instanceof Error ? error.message : 'Fallo de red')
    }
    let body: XmlElement

    try { body = readXml(reply.body) } catch { return local('SERVICE_FAILURE', `Respuesta ilegible (HTTP ${reply.status})`, String(reply.status)) }
    const fault = find(body, 'Fault')

    if (fault) {
      const reason = textOf(fault, 'Reason/Text') ?? 'Fallo SOAP'
      const subcode = textOf(fault, 'Code/Subcode/Value') ?? ''

      // Un rechazo de seguridad ocurre antes de procesar el documento.
      return local(/InvalidSecurity|FailedAuthentication|MustUnderstand|ActionNotSupported/i.test(subcode) ? 'CONFIGURATION' : 'SERVICE_FAILURE', reason, subcode || String(reply.status))
    }
    const result = find(body, `${operation}Result`)

    if (reply.status !== 200 || !result) return local('SERVICE_FAILURE', `Respuesta inesperada (HTTP ${reply.status})`, String(reply.status))

    return result
  }

  private async document (operation: string, parameters: Array<[string, string]>): Promise<ServiceReply> {
    const result = await this.call(operation, parameters)

    return 'outcome' in result ? result : interpretReply(result)
  }

  send (fileName: string, xml: string): Promise<ServiceReply> {
    return this.document('SendBillSync', [['fileName', `${fileName}.zip`], ['contentFile', zipSingle(`${fileName}.xml`, Buffer.from(xml, 'utf8')).toString('base64')]])
  }

  /** Estado de un documento por su CUFE, CUDE o CUDS. */
  status (code: string): Promise<ServiceReply> { return this.document('GetStatus', [['trackId', code]]) }

  /** Set de pruebas de habilitación (asíncrono): devuelve el ZipKey para consultar con GetStatusZip. */
  async sendTestSet (fileName: string, xml: string, testSetId: string): Promise<ServiceReply> {
    if (this.environment !== 'TEST') throw new Error('El set de pruebas solo existe en habilitación')
    const result = await this.call('SendTestSetAsync', [
      ['fileName', `${fileName}.zip`], ['contentFile', zipSingle(`${fileName}.xml`, Buffer.from(xml, 'utf8')).toString('base64')], ['testSetId', testSetId]
    ])

    if ('outcome' in result) return result
    const key = textOf(result, 'ZipKey')?.slice(0, 120) ?? null

    // Aceptado para procesar, no validado: queda incierto hasta consultar su estado.
    return { outcome: { kind: 'SERVICE_FAILURE' }, statusCode: key ? 'QUEUED' : null, messages: key ? [] : ['La DIAN no devolvió el identificador del envío'], applicationResponse: null, trackId: key }
  }

  async statusZip (trackId: string): Promise<ServiceReply> {
    const result = await this.call('GetStatusZip', [['trackId', trackId]])

    if ('outcome' in result) return result
    const item = find(result, 'DianResponse')

    return item ? interpretReply(item) : local('SERVICE_FAILURE', 'La DIAN aún no tiene resultado del envío', 'QUEUED')
  }
}
