import {
 type FiscalParty, isFinalConsumer, TAX_SCHEME_NAME
} from '../../domain/fiscal-document'
import { pendingContingency } from '../../domain/lifecycle'
import type { StoredDocument } from '../../domain/ports'
import { DS, XADES } from '../signature/xades-signer'
import { CODE_SCHEME } from './ubl-document'
import { el, type XmlNode } from './xml-node'
import {
 find, readXml, textOf, type XmlElement
} from './xml-reader'

const UBL = 'urn:oasis:names:specification:ubl:schema:xsd:'
const VALIDATOR = 'Unidad Especial Dirección de Impuestos y Aduanas Nacionales'

export class ContainerError extends Error {}

const party = (name: string, value: FiscalParty): XmlNode => {
  const scheme = isFinalConsumer(value) ? 'ZZ' : value.taxScheme

  return el(name, el('cac:PartyTaxScheme', [
    el('cbc:RegistrationName', value.legalName),
    el('cbc:CompanyID', value.documentNumber, { schemeAgencyID: '195', schemeID: value.documentCode === '31' ? value.verificationDigit : null, schemeName: value.documentCode }),
    el('cbc:TaxLevelCode', value.responsibilities.join(';')),
    el('cac:TaxScheme', [el('cbc:ID', scheme), el('cbc:Name', TAX_SCHEME_NAME[scheme] ?? scheme)])
  ]))
}
const embedded = (xml: string): XmlNode => el('cac:Attachment', el('cac:ExternalReference', [
  el('cbc:MimeCode', 'text/xml'), el('cbc:EncodingCode', 'UTF-8'), el('cbc:Description', xml)
]))

/** La validación tal como la DIAN la respondió. */
function validation (stored: StoredDocument): XmlNode {
  if (stored.status !== 'ACCEPTED' || !stored.applicationResponse) throw new ContainerError('El documento aún no tiene la validación de la DIAN')
  let response: XmlElement

  try { response = readXml(stored.applicationResponse) } catch { throw new ContainerError('La respuesta guardada de la DIAN no se puede leer') }
  const result = textOf(find(response, 'DocumentResponse'), 'Response/ResponseCode')
  const date = textOf(response, 'IssueDate')
  const time = textOf(response, 'IssueTime')

  if (!result || !date || !time) throw new ContainerError('La respuesta guardada de la DIAN no trae el resultado de la validación')

  return el('cac:ParentDocumentLineReference', [
    el('cbc:LineID', '1'),
    el('cac:DocumentReference', [
      el('cbc:ID', stored.fullNumber), el('cbc:UUID', stored.code, { schemeName: CODE_SCHEME[stored.snapshot.type] }), el('cbc:IssueDate', date), el('cbc:DocumentType', 'ApplicationResponse'),
      embedded(stored.applicationResponse),
      el('cac:ResultOfVerification', [el('cbc:ValidatorID', VALIDATOR), el('cbc:ValidationResultCode', result), el('cbc:ValidationDate', date), el('cbc:ValidationTime', time)])
    ])
  ])
}

/**
 * Contenedor AttachedDocument (anexo FE §6.4): el documento firmado y la validación de la DIAN en un solo archivo. Es lo
 * que se entrega al adquiriente. Nada de la validación se completa a mano: solo la factura en contingencia sale sin ella.
 */
export function attachedDocument (stored: StoredDocument, at: { date: string, time: string }): XmlNode {
  const response = pendingContingency(stored) ? [] : [validation(stored)]
  const { snapshot: doc, issuance } = stored

  return el('AttachedDocument', [
    el('ext:UBLExtensions'),
    el('cbc:UBLVersionID', 'UBL 2.1'), el('cbc:CustomizationID', 'Documentos adjuntos'), el('cbc:ProfileID', 'Factura Electrónica de Venta'),
    el('cbc:ProfileExecutionID', issuance.environment === 'PRODUCTION' ? '1' : '2'), el('cbc:ID', stored.fullNumber),
    el('cbc:IssueDate', at.date), el('cbc:IssueTime', at.time), el('cbc:DocumentType', 'Contenedor de Factura Electrónica'), el('cbc:ParentDocumentID', stored.fullNumber),
    party('cac:SenderParty', doc.issuer), party('cac:ReceiverParty', doc.counterparty),
    embedded(stored.xml),
    ...response
  ], {}, {
    '': `${UBL}AttachedDocument-2`, cac: `${UBL}CommonAggregateComponents-2`, cbc: `${UBL}CommonBasicComponents-2`, ext: `${UBL}CommonExtensionComponents-2`, ds: DS, xades: XADES
  })
}
