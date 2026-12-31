import { request } from 'node:https'

export type TransportReply = { kind: 'REPLY', status: number, body: string } | { kind: 'NOT_SENT' | 'UNCERTAIN', code: string }
export type Transport = (url: string, options: { headers: Record<string, string>, body: string }) => Promise<TransportReply>

const TIMEOUT_MS = 15_000
const MAX_BYTES = 256 * 1024
/** La conexión no llegó a abrirse: el proveedor no recibió nada. */
const NEVER_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'])

/** `node:https` y no `fetch`: el binario de escritorio puede correr en una versión de Node sin él. No sigue redirecciones. */
export const httpsTransport: Transport = (url, { headers, body }) => new Promise(resolve => {
  let done = false
  const finish = (reply: TransportReply): void => { if (!done) { done = true; clearTimeout(timer); resolve(reply) } }
  const call = request(url, { method: 'POST', headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } }, response => {
    const chunks: Buffer[] = []
    let size = 0

    response.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BYTES) { finish({ kind: 'UNCERTAIN', code: 'RESPONSE_TOO_LARGE' }); call.destroy() } else chunks.push(chunk)
    })
    response.on('end', () => { finish({ kind: 'REPLY', status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }) })
    response.on('error', () => { finish({ kind: 'UNCERTAIN', code: 'RESPONSE_INTERRUPTED' }) })
  })
  // Plazo total: un servidor que gotea bytes no deja la consulta abierta.
  const timer = setTimeout(() => { finish({ kind: 'UNCERTAIN', code: 'TIMEOUT' }); call.destroy() }, TIMEOUT_MS)

  call.on('error', (error: NodeJS.ErrnoException) => { finish({ kind: NEVER_CONNECTED.has(error.code ?? '') ? 'NOT_SENT' : 'UNCERTAIN', code: error.code ?? 'NETWORK' }) })
  call.end(body)
})
