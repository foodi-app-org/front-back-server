import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { nitCheckDigit } from '@modules/third_parties/domain/third-party'
import { createHourlyQuota } from '@modules/whatsapp_sessions/application/whatsapp-sessions.service'
import { hasPermission } from '@shared/infrastructure/authorization/permission-catalog'
import { isEmailConfigured } from '@shared/infrastructure/mail/email-sender.factory'
import type { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import {
 FiscalAdminError, FiscalAdminService
} from '../../application/fiscal-admin.service'
import { DeliveryError, type DeliveryResult } from '../../application/fiscal-delivery'
import { fiscalRepresentation } from '../../application/representation'
import type { FiscalSettings } from '../../domain/eligibility'
import { maskEmail } from '../../domain/email'
import { type FiscalParty, money } from '../../domain/fiscal-document'
import { deliverable } from '../../domain/lifecycle'
import {
 CredentialError, type FiscalIntent, type IntentStatus, type StoredDocument
} from '../../domain/ports'
import { simulatorActive } from '../../infrastructure/development/dian-simulator'
import { scheduleFiscal } from '../../infrastructure/fiscal-schedule'
import { missingTable } from '../../infrastructure/missing-table'
import type { PageCursor } from '../../infrastructure/repositories/fiscal.repository'
import { ContainerError } from '../../infrastructure/xml/attached-document'
import { readReceivedDocument, ReceivedDocumentError } from '../../infrastructure/xml/received-document'
import { XmlReadError } from '../../infrastructure/xml/xml-reader'
import { authorizeCredential } from '../../main/credential-command'
import { fiscalContext, productionAllowed } from '../../main/fiscal.factory'

const EMAILS_PER_HOUR = 60
const emailQuota = createHourlyQuota(EMAILS_PER_HOUR)
const MAX = 100
const iso = (ms: number | null): string | null => ms === null ? null : new Date(ms).toISOString()
const limitOf = (limit?: number | null): number => Math.min(MAX, Math.max(1, limit ?? 50))
const cursorOf = (ms: number, id: string): string => `${ms}:${id}`
const pageAfter = (cursor?: string | null): PageCursor | null => {
  if (!cursor) return null
  const [, ms, id] = /^(\d{1,15}):([\w-]{1,36})$/.exec(cursor) ?? []

  if (!id) throw new GraphQLError('La página pedida no es válida', { extensions: { code: 'BAD_USER_INPUT' } })

  return { ms: Number(ms), id }
}
const intentView = (intent: FiscalIntent) => ({ ...intent, createdAt: iso(intent.createdAtMs), cursor: cursorOf(intent.createdAtMs, intent.id) })
const can = (context: GraphQLContext, view: string): boolean => Boolean(context.access && hasPermission(context.access.permissions, view, 'read'))
/** El correo del cliente es dato personal: orders:read no basta para verlo. */
const seesEmails = (context: GraphQLContext): boolean => can(context, 'clients') || can(context, 'finance')
const documentView = (document: StoredDocument & { payableMinor?: unknown, taxesMinor?: unknown }) => ({
  id: document.id, docType: document.docType, environment: document.environment, number: document.fullNumber, code: document.code, status: document.status, contingency: document.contingency,
  saleId: document.saleId, reference: document.reference, payable: money(String(document.payableMinor)), taxes: money(String(document.taxesMinor)), messages: document.messages,
  statusCode: document.statusCode, attempts: document.attempts, nextAttemptAt: iso(document.nextAttemptAtMs), issuedAt: iso(document.issuedAtMs), acceptedAt: iso(document.acceptedAtMs),
  cursor: cursorOf(document.issuedAtMs, document.id), intentId: document.intentId, sourceKind: document.sourceKind, sourceId: document.sourceId, duplicate: document.duplicate,
  deliverable: deliverable(document), versionUnconfirmed: document.versionUnconfirmed
})
const open = (context: GraphQLContext) => {
  const actor = sessionActor(context)
  const { repository, vault, source, fence, probe, container, delivery } = fiscalContext(actor.storeId)

  return { actor, repository, source, container, delivery, admin: new FiscalAdminService(repository, { checkDigit: nitCheckDigit, vaultAvailable: () => vault.available, productionAllowed, fence, probe, taxesReady: () => source.taxesReady(new Date()) }) }
}
const mutate = async (context: GraphQLContext, message: string, work: (scope: ReturnType<typeof open>) => Promise<unknown>) => {
  try {
    await work(open(context))

    return { success: true, message, code: null }
  } catch (error) {
    if (error instanceof FiscalAdminError || error instanceof DeliveryError) return { success: false, message: error.message, code: error.code }
    if (error instanceof ContainerError || error instanceof CredentialError) return { success: false, message: error.message, code: 'CONTAINER' }
    throw error
  }
}
const check = (condition: unknown, code: string, message: string): void => { if (!condition) throw new FiscalAdminError(code, message) }

/** Un comercio sin las tablas del módulo no lo usa: no es un error. */
const orWithoutTables = async <T>(work: Promise<T>, empty: T): Promise<T> => work.catch((error: unknown) => { if (missingTable(error)) return empty

 throw error })

export const electronicInvoicingResolvers = {
  FiscalIntent: {
    manualNoteAllowed: (intent: FiscalIntent, _: unknown, context: GraphQLContext) => open(context).repository.manualNoteAllowed(intent)
  },
  FiscalDocument: {
    reissuable: (document: ReturnType<typeof documentView>, _: unknown, context: GraphQLContext) => open(context).admin.canReissue(document),
    transmissions: async (document: { id: string }, _: unknown, context: GraphQLContext) =>
      (await open(context).repository.transmissions(document.id)).map(row => ({ ...row, startedAt: iso(row.startedAtMs), endedAt: iso(row.endedAtMs) })),
    deliveries: async (document: { id: string }, _: unknown, context: GraphQLContext) =>
      (await open(context).repository.deliveries(document.id)).filter(row => row.status !== 'SKIPPED').map(row => ({ ...row, recipient: seesEmails(context) || !row.recipient ? row.recipient : maskEmail(row.recipient), createdAt: iso(row.createdAtMs), endedAt: iso(row.endedAtMs) }))
  },
  Query: {
    fiscalEnabled: async (_: unknown, __: unknown, context: GraphQLContext) => (await orWithoutTables<{ enabled: boolean }>(open(context).repository.settings(), { enabled: false })).enabled,
    fiscalSettings: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const settings = await open(context).repository.settings()

      return { ...settings, activatedAt: iso(settings.activatedAtMs), emailDelivery: Boolean(settings.emailSinceMs) }
    },
    fiscalReadiness: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { admin, repository } = open(context)
      const [readiness, { environment }] = await Promise.all([admin.readiness(), repository.settings()])

      return { ...readiness, simulated: simulatorActive(environment), mailConfigured: isEmailConfigured() }
    },
    fiscalCustomer: (_: unknown, { clientId }: { clientId: string }, context: GraphQLContext) => open(context).source.customer(clientId),
    fiscalRanges: (_: unknown, __: unknown, context: GraphQLContext) => open(context).admin.ranges(),
    fiscalDocuments: async (_: unknown, args: { status?: string | null, docType?: string | null, after?: string | null, limit?: number | null }, context: GraphQLContext) =>
      (await open(context).repository.documentPage({ status: args.status ?? null, docType: args.docType ?? null, after: pageAfter(args.after) }, limitOf(args.limit))).map(documentView),
    fiscalDocument: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => { const document = await open(context).repository.document({ id })

 return document && documentView(document) },
    fiscalDocumentXml: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => (await open(context).repository.document({ id }))?.xml ?? null,
    fiscalDocumentPackage: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => {
      const { repository, container } = open(context)
      const document = await repository.document({ id })

      if (!document) throw new GraphQLError('El documento no existe o no pertenece a este comercio', { extensions: { code: 'NOT_FOUND' } })
      try {
        const { fileName, content } = await container(document)

        return { fileName, content: content.toString('base64') }
      } catch (error) {
        if (error instanceof ContainerError || error instanceof CredentialError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT' } })
        throw error
      }
    },
    fiscalRepresentation: async (_: unknown, { id }: { id: string }, context: GraphQLContext) => {
      const document = await open(context).repository.document({ id })
      const view = document && fiscalRepresentation(document)

      return view && !seesEmails(context) ? { ...view, customer: { ...view.customer, email: null } } : view
    },
    fiscalSaleState: async (_: unknown, { reference }: { reference: string }, context: GraphQLContext) => {
      const { repository } = open(context)
      const settings = await orWithoutTables<FiscalSettings | null>(repository.settings(), null)

      if (!settings) return { enabled: false, intent: null, adjustments: [], documents: [] }
      const { enabled } = settings
      const [intent, adjustments] = await Promise.all([repository.intent({ sourceKind: 'SALE', reference }), repository.refundIntents(reference, MAX)])
      const documents = intent ? await repository.documents({ saleId: intent.sourceId }, MAX) : []

      return { enabled, intent: intent && intentView(intent), adjustments: adjustments.map(intentView), documents: documents.map(documentView) }
    },
    fiscalIntents: async (_: unknown, args: { status: IntentStatus, after?: string | null, limit?: number | null }, context: GraphQLContext) => (await open(context).repository.intents(args.status, limitOf(args.limit), pageAfter(args.after))).map(intentView),
    fiscalPeriodSummary: async (_: unknown, { from, to }: { from: string, to: string }, context: GraphQLContext) => {
      const start = Date.parse(`${from}T00:00:00-05:00`)
      const end = Date.parse(`${to}T00:00:00-05:00`) + 86_400_000

      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !(end > start)) throw new GraphQLError('El período no es válido', { extensions: { code: 'BAD_USER_INPUT' } })

      return (await open(context).repository.periodSummary(start, end)).map(row => ({ ...row, payable: money(row.payableMinor), taxes: money(row.taxesMinor) }))
    },
    readReceivedFiscalDocument: (_: unknown, { xml }: { xml: string }, context: GraphQLContext) => {
      open(context)
      try { return readReceivedDocument(xml) } catch (error) {
        if (error instanceof ReceivedDocumentError || error instanceof XmlReadError) throw new GraphQLError(error.message, { extensions: { code: 'BAD_USER_INPUT' } })
        throw error
      }
    },
    fiscalAttention: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { repository, admin } = open(context)
      const found = await orWithoutTables(repository.attention(), null)

      if (!found) return { blocked: 0, rejected: 0, unsent: 0, unsentSince: null, unsentReason: null, deliveryFailed: 0, alerts: [] }

      return { ...found, unsentSince: iso(found.unsentSinceMs), alerts: await admin.alerts() }
    },
    fiscalStatusCounts: (_: unknown, __: unknown, context: GraphQLContext) => open(context).repository.counts()
  },
  Mutation: {
    updateFiscalSettings: (_: unknown, { input: { emailDelivery, ...input } }: { input: Partial<FiscalSettings> & { emailDelivery?: boolean | null } }, context: GraphQLContext) =>
      mutate(context, 'Configuración fiscal guardada', async ({ admin, actor }) => {
        await admin.updateSettings({ ...input, ...(typeof emailDelivery === 'boolean' ? { emailDelivery } : {}) }, actor.id)
        scheduleFiscal(actor.storeId) }),
    setFiscalEnabled: (_: unknown, { enabled }: { enabled: boolean }, context: GraphQLContext) =>
      mutate(context, enabled ? 'Facturación electrónica activada' : 'Facturación electrónica desactivada', async ({ admin, actor }) => { await admin.setEnabled(enabled, actor.id); scheduleFiscal(actor.storeId) }),
    createFiscalRange: (_: unknown, { input }: { input: Parameters<FiscalAdminService['createRange']>[0] }, context: GraphQLContext) =>
      mutate(context, 'Rango de numeración creado', async ({ admin, actor }) => { await admin.createRange(input, actor.id); scheduleFiscal(actor.storeId) }),
    closeFiscalRange: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      mutate(context, 'Rango cerrado', async ({ repository }) => { check(await repository.closeRange(id, Date.now()), 'RANGE_NOT_FOUND', 'El rango no existe o ya está cerrado') }),
    reconcileFiscalRange: (_: unknown, { id, nextNumber }: { id: string, nextNumber: string }, context: GraphQLContext) =>
      mutate(context, 'Consecutivo conciliado', async ({ admin, actor }) => { await admin.reconcileRange(id, nextNumber); scheduleFiscal(actor.storeId) }),
    setFiscalCustomer: (_: unknown, { clientId, party }: { clientId: string, party: FiscalParty }, context: GraphQLContext) =>
      mutate(context, 'Datos fiscales del cliente guardados', async ({ admin, actor }) => { await admin.setCustomer(clientId, party, actor.id); scheduleFiscal(actor.storeId) }),
    retryFiscalIntent: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      mutate(context, 'Se intentará expedir de nuevo', async ({ admin, actor }) => { await admin.retry(id); scheduleFiscal(actor.storeId) }),
    reissueFiscalDocument: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      mutate(context, 'Se expedirá un documento nuevo', async ({ admin, actor }) => { await admin.reissue(id); scheduleFiscal(actor.storeId) }),
    sendFiscalDocument: (_: unknown, { id, email }: { id: string, email?: string | null }, context: GraphQLContext) =>
      mutate(context, 'Documento enviado', async ({ delivery, actor }) => {
        const release = emailQuota(actor.storeId)

        if (!release) throw new FiscalAdminError('RATE_LIMITED', 'Se enviaron muchos correos en poco tiempo. Espera un momento')
        let result: DeliveryResult

        try { result = await delivery.send(id, email ?? null, 'MANUAL', actor.id, !can(context, 'finance')) } catch (error) {
          // Rechazado antes de salir: no gasta el cupo. Probar destinos sí: permitiría adivinar el correo enmascarado.
          if ((error instanceof DeliveryError && error.code !== 'RECIPIENT_NOT_ALLOWED') || error instanceof ContainerError || error instanceof CredentialError) release()
          throw error
        }
        if (result === 'NOT_SENT') release()
        check(result === 'SENT', 'MAIL_FAILED', 'No se pudo enviar el correo. Revisa la dirección y vuelve a intentarlo')
      }),
    authorizeFiscalCredential: async (_: unknown, __: unknown, context: GraphQLContext) => {
      const { actor } = open(context)

      try { return { success: true, message: 'Autorizado', grant: await authorizeCredential(actor.storeId, actor.id) } } catch (error) {
        if (error instanceof CredentialError) return { success: false, message: error.message, grant: null }
        throw error
      }
    }
  }
}
