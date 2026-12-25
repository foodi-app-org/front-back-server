import {
 createHash, createPrivateKey, createSign, type KeyObject, randomUUID, X509Certificate
} from 'node:crypto'

import { CredentialError } from '../../domain/ports'
import {
 canonicalize, el, type XmlNode
} from '../xml/xml-node'

export const DS = 'http://www.w3.org/2000/09/xmldsig#'
export const XADES = 'http://uri.etsi.org/01903/v1.3.2#'
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256'
/** Política de firma v2 de la DIAN y SHA-256 del PDF publicado (verificado contra el archivo oficial). */
const POLICY = {
  id: 'https://facturaelectronica.dian.gov.co/politicadefirma/v2/politicadefirmav2.pdf',
  description: 'Política de firma para facturas electrónicas de la República de Colombia.',
  digest: 'dMoMvtcG5aIzgYo0tIsSQeVJBDnUnfSOfBpxXrmor0Y='
}

export interface SigningIdentity { key: KeyObject, certificate: X509Certificate, chain: X509Certificate[] }
export class CertificateError extends CredentialError {}

const PEM = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g

/** Abre clave y cadena en PEM y comprueba que se correspondan. El primer certificado es el del firmante. */
export function openIdentity (keyPem: string, certificatesPem: string, passphrase?: string): SigningIdentity {
  let key: KeyObject
  let certificates: X509Certificate[]

  try {
    key = createPrivateKey({ key: keyPem, ...(passphrase ? { passphrase } : {}) })
    certificates = (certificatesPem.match(PEM) ?? []).map(pem => new X509Certificate(pem))
  } catch { throw new CertificateError('No se pudo abrir el certificado: revisa el archivo y la contraseña') }
  const certificate = certificates[0]

  if (!certificate) throw new CertificateError('El archivo no contiene certificados')
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new CertificateError('La clave debe ser RSA de 2048 bits o más')
  if (!certificate.checkPrivateKey(key)) throw new CertificateError('La clave privada no corresponde al certificado')
  const chain = certificates.slice(1)

  for (const [index, issuer] of chain.entries()) if (!certificates[index].verify(issuer.publicKey)) throw new CertificateError('La cadena del certificado está incompleta o en otro orden')

  return { key, certificate, chain }
}

export const assertUsable = ({ certificate }: SigningIdentity, at: Date): void => {
  if (at < new Date(certificate.validFrom) || at > new Date(certificate.validTo)) throw new CertificateError('El certificado de firma no está vigente')
}

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('base64')
/** RFC 2253: del RDN más específico al más general, separados por coma. */
const issuerName = (certificate: X509Certificate): string => certificate.issuer.split('\n').reverse()
  .map(rdn => { const at = rdn.indexOf('=')

 return `${rdn.slice(0, at)}=${rdn.slice(at + 1).replace(/([,+"\\<>;])/g, '\\$1')}` }).join(',')
const digest = (value: string): XmlNode[] => [el('ds:DigestMethod', null, { Algorithm: SHA256 }), el('ds:DigestValue', value)]

/**
 * Firma XAdES-EPES enveloped. `document` se firma completo, sin la firma; `namespaces` son los de su raíz, que
 * heredan los fragmentos firmados (C14N inclusiva). Devuelve el nodo `ds:Signature` para insertarlo en ExtensionContent.
 */
export function signatureNode (document: XmlNode, identity: SigningIdentity, signedAt: string, role: 'supplier' | 'third party' = 'supplier'): XmlNode {
  const id = `xmldsig-${randomUUID()}`
  const scope = document.namespaces
  const chain = [identity.certificate, ...identity.chain]
  const keyInfo = el('ds:KeyInfo', el('ds:X509Data', chain.map(item => el('ds:X509Certificate', item.raw.toString('base64')))), { Id: `${id}-keyinfo` })
  const properties = el('xades:SignedProperties', el('xades:SignedSignatureProperties', [
    el('xades:SigningTime', signedAt),
    el('xades:SigningCertificate', chain.map(item => el('xades:Cert', [
      el('xades:CertDigest', digest(sha256(item.raw))),
      el('xades:IssuerSerial', [el('ds:X509IssuerName', issuerName(item)), el('ds:X509SerialNumber', BigInt(`0x${item.serialNumber}`).toString())])
    ]))),
    el('xades:SignaturePolicyIdentifier', el('xades:SignaturePolicyId', [
      el('xades:SigPolicyId', [el('xades:Identifier', POLICY.id), el('xades:Description', POLICY.description)]),
      el('xades:SigPolicyHash', digest(POLICY.digest))
    ])),
    el('xades:SignerRole', el('xades:ClaimedRoles', el('xades:ClaimedRole', role)))
  ]), { Id: `${id}-signedprops` })
  const signedInfo = el('ds:SignedInfo', [
    el('ds:CanonicalizationMethod', null, { Algorithm: C14N }),
    el('ds:SignatureMethod', null, { Algorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256' }),
    el('ds:Reference', [el('ds:Transforms', el('ds:Transform', null, { Algorithm: `${DS}enveloped-signature` })), ...digest(sha256(canonicalize(document)))], { Id: `${id}-ref0`, URI: '' }),
    el('ds:Reference', digest(sha256(canonicalize(keyInfo, { scope }))), { URI: `#${id}-keyinfo` }),
    el('ds:Reference', digest(sha256(canonicalize(properties, { scope }))), { Type: 'http://uri.etsi.org/01903#SignedProperties', URI: `#${id}-signedprops` })
  ])
  const signature = createSign('RSA-SHA256').update(canonicalize(signedInfo, { scope })).sign(identity.key, 'base64')

  return el('ds:Signature', [
    signedInfo, el('ds:SignatureValue', signature, { Id: `${id}-sigvalue` }), keyInfo,
    el('ds:Object', el('xades:QualifyingProperties', properties, { Target: `#${id}` }))
  ], { Id: id })
}
