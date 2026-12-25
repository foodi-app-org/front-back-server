import {
 createHash, createSign, randomUUID
} from 'node:crypto'

import type { SigningIdentity } from '../signature/xades-signer'
import { DS } from '../signature/xades-signer'
import {
 canonicalize, el, type XmlNode
} from '../xml/xml-node'

const SOAP = 'http://www.w3.org/2003/05/soap-envelope'
const WSA = 'http://www.w3.org/2005/08/addressing'
const WSS = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-'
const WCF = 'http://wcf.dian.colombia'
const EXCLUSIVE = 'http://www.w3.org/2001/10/xml-exc-c14n#'

export const actionOf = (operation: string): string => `${WCF}/IWcfDianCustomerServices/${operation}`

/**
 * Sobre SOAP 1.2 con WS-Security según la WS-Policy del WSDL: marca de tiempo, token X.509 y firma RSA-SHA256 del
 * encabezado wsa:To con canonicalización exclusiva.
 */
export function soapEnvelope (operation: string, parameters: ReadonlyArray<readonly [string, string]>, endpoint: string, identity: SigningIdentity, now: Date): string {
  const id = randomUUID().replace(/-/g, '')
  const namespaces = {
    soap: SOAP, wcf: WCF, wsa: WSA, ds: DS, wsse: `${WSS}wssecurity-secext-1.0.xsd`, wsu: `${WSS}wssecurity-utility-1.0.xsd`
  }
  const to = el('wsa:To', endpoint, { 'wsu:Id': `id-${id}` })
  const signedInfo = el('ds:SignedInfo', [
    el('ds:CanonicalizationMethod', null, { Algorithm: EXCLUSIVE }),
    el('ds:SignatureMethod', null, { Algorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256' }),
    el('ds:Reference', [
      el('ds:Transforms', el('ds:Transform', null, { Algorithm: EXCLUSIVE })),
      el('ds:DigestMethod', null, { Algorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' }),
      el('ds:DigestValue', createHash('sha256').update(canonicalize(to, { scope: namespaces, exclusive: true })).digest('base64'))
    ], { URI: `#id-${id}` })
  ])
  const signature = createSign('RSA-SHA256').update(canonicalize(signedInfo, { scope: namespaces, exclusive: true })).sign(identity.key, 'base64')
  const security: XmlNode = el('wsse:Security', [
    el('wsu:Timestamp', [el('wsu:Created', now.toISOString()), el('wsu:Expires', new Date(now.getTime() + 5 * 60_000).toISOString())], { 'wsu:Id': `TS-${id}` }),
    el('wsse:BinarySecurityToken', identity.certificate.raw.toString('base64'), {
      EncodingType: `${WSS}soap-message-security-1.0#Base64Binary`, ValueType: `${WSS}x509-token-profile-1.0#X509v3`, 'wsu:Id': `X509-${id}`
    }),
    el('ds:Signature', [signedInfo, el('ds:SignatureValue', signature), el('ds:KeyInfo', el('wsse:SecurityTokenReference',
      el('wsse:Reference', null, { URI: `#X509-${id}`, ValueType: `${WSS}x509-token-profile-1.0#X509v3` })))], { Id: `SIG-${id}` })
  ], { 'soap:mustUnderstand': '1' })

  return canonicalize(el('soap:Envelope', [
    el('soap:Header', [security, el('wsa:Action', actionOf(operation)), to]),
    el('soap:Body', el(`wcf:${operation}`, parameters.map(([name, value]) => el(`wcf:${name}`, value))))
  ], {}, namespaces))
}
