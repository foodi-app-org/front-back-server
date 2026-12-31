import { GraphQLError } from 'graphql'
import { authorizedCash, sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { asGraphql } from '@modules/sales_refunds/interfaces/graphql/resolvers/sale-refunds.resolver'
import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import type { GraphQLContext } from '@shared/types/context'

import { LatestOnly } from '../../../application/latest-only'
import type { CorrectionInput } from '../../../application/use-cases/manage-sale-corrections.usecase'
import { type CatalogStatus, unitKey } from '../../../domain/correction-work'
import {
 CorrectionError, type CorrectionQuote, type CorrectionStatus, requestExpired, type SaleCorrection
} from '../../../domain/sale-correction'
import { saleVersionLinks } from '../../../infrastructure/queries/sale-version-links'
import { SaleCorrectionsFactory } from '../../../main/factories/sale-corrections.factory'

/** El motor de devoluciones trabaja por dentro: sus avisos se dicen en los términos de quien corrige una venta. */
const REFUND_MESSAGES: Record<string, string> = {
  REFUND_EXTERNAL_REFERENCE_DUPLICATE: 'Esa referencia de pago ya respalda otra devolución. Escribe la de este pago o déjala vacía',
  REFUND_IDEMPOTENCY_CONFLICT: 'Esta corrección ya se registró. Vuelve a abrir la venta para ver cómo quedó',
  REFUND_RETRYABLE: 'Otra operación está usando la caja. Espera un momento y vuelve a intentarlo'
}
const guarded = async <T>(work: () => Promise<T>): Promise<T> => await translated(async () => {
  try {
    return await work()
  } catch (error) {
    if (error instanceof CorrectionError) throw new GraphQLError(error.message, { extensions: { code: error.code } })
    // El precio, el producto o el complemento ya no sirven en el catálogo: rechazo definitivo con su explicación.
    if (error instanceof Error && ['SaleValidationError', 'TaxResolutionError'].includes(error.name)) throw new GraphQLError(error.message, { extensions: { code: 'CORRECTION_CATALOG' } })
    throw error
  }
})

async function translated<T> (work: () => Promise<T>): Promise<T> {
  try {
    return await asGraphql(work)
  } catch (error) {
    const code = error instanceof GraphQLError ? String(error.extensions.code) : ''

    if (code in REFUND_MESSAGES) throw new GraphQLError(REFUND_MESSAGES[code], { extensions: { code } })
    throw error
  }
}
const previews = new LatestOnly(() => new CorrectionError('CORRECTION_PREVIEW_REPLACED', 'Llegó una vista previa más reciente'))
/** El comercio y la persona salen siempre de la sesión, nunca de los argumentos. */
const corrections = (context: GraphQLContext) => SaleCorrectionsFactory(authorizedCash(context, 'collect'))
/** Una lista repite las mismas dos o tres personas en cada fila: cada nombre se consulta una vez por petición. */
const names = new WeakMap<GraphQLContext, Map<string, Promise<string | null>>>()
const nameOf = async (userId: string | null, context: GraphQLContext): Promise<string | null> => {
  if (!userId) return null
  const known = names.get(context) ?? new Map<string, Promise<string | null>>()

  names.set(context, known)
  let name = known.get(userId)

  if (!name) {
    name = models.User.schema('public').findOne({ attributes: ['name'], where: { id: userId }, raw: true })
      .then(user => (user as unknown as { name: string | null } | null)?.name?.trim() || null)
    known.set(userId, name)
  }

  return await name
}
/** La ganancia deja despejar el costo: solo la ve quien ya puede verla en el tablero o en finanzas. */
const seesProfit = ({ access }: GraphQLContext): boolean => access?.isOwner === true || access?.permissions.dashboard?.includes('read') === true || access?.permissions.finance?.includes('read') === true
/** `drawerName` y `changes`: una corrección guardada antes de que existieran no se puede reescribir, y debe seguir viéndose. */
const quoteView = (quote: CorrectionQuote, context: GraphQLContext) => ({
  ...quote, registerName: quote.originalSession.registerName, originalSessionStatus: quote.originalSession.status, drawerName: quote.drawerName ?? quote.originalSession.registerName, changes: quote.changes ?? [],
  profitDeltaMinor: seesProfit(context) ? quote.profitDeltaMinor : null
})
const catalogView = (status: CatalogStatus | undefined) => ({ catalogState: status?.state ?? null, image: status?.image ?? null })

type Resolve<T> = (correction: SaleCorrection, args: unknown, context: GraphQLContext) => T

export const saleCorrectionsResolvers = {
  SaleCorrection: {
    quote: ((correction, _args, context) => quoteView(correction.quote, context)) as Resolve<unknown>,
    requestedByName: (async (correction, _args, context) => await nameOf(correction.requestedBy, context)) as Resolve<Promise<string | null>>,
    approvedByName: (async (correction, _args, context) => await nameOf(correction.approvedBy, context)) as Resolve<Promise<string | null>>,
    rejectedByName: (async (correction, _args, context) => await nameOf(correction.rejectedBy, context)) as Resolve<Promise<string | null>>,
    appliedByName: (async (correction, _args, context) => await nameOf(correction.appliedBy, context)) as Resolve<Promise<string | null>>,
    mine: (correction: SaleCorrection, _args: unknown, context: GraphQLContext) => correction.requestedBy === sessionActor(context).id,
    expired: (correction: SaleCorrection) => requestExpired(correction, new Date())
  },
  Query: {
    saleForCorrection: async (_: unknown, args: { saleReference: string }, context: GraphQLContext) => await guarded(async () => {
      const { sale, payment, methods, catalog, ownSessions, originalSession, open, versions } = await corrections(context).open(args.saleReference)

      return {
        saleReference: sale.reference, soldAt: sale.createdAt.toISOString(), netMinor: sale.netMinor.toString(), discountMinor: sale.discountMinor.toString(),
        discountType: sale.discount?.type ?? null, discountValue: sale.discount?.value ?? null, lines: sale.lines.map(({ terms, ...line }) => ({
          ...line, unitPrice: terms.unitPrice, ...catalogView(catalog.get(unitKey({ unitType: 'PRODUCT', unitId: line.productId }))),
          extras: line.extras.map(extra => ({ ...extra, ...catalogView(catalog.get(unitKey({ unitType: 'EXTRA', unitId: extra.extraId }))) }))
        })),
        paymentMethodId: payment?.payId ?? null, paymentMethodName: payment?.methodNameSnapshot ?? null, paymentKind: payment?.paymentKind ?? null, settledMinor: payment ? String(payment.settlementAmountMinor) : null,
        registerName: originalSession?.registerName ?? null, sessionId: originalSession?.id ?? null, sessionStatus: originalSession?.status ?? null, sessionMine: originalSession?.mine ?? false, ownSessions, methods, open, versions
      }
    }),
    quoteSaleCorrection: async (_: unknown, args: { input: CorrectionInput }, context: GraphQLContext) => await guarded(async () => {
      const actor = sessionActor(context)
      const { quote, hash } = await previews.run(`${actor.storeId}:${actor.id}`, async () => await corrections(context).quote(args.input))

      return { quote: quoteView(quote, context), hash }
    }),
    saleVersionLinks: async (_: unknown, args: { saleReference: string }, context: GraphQLContext) => await saleVersionLinks(sessionActor(context).storeId, String(args.saleReference ?? '').trim()),
    saleCorrections: async (_: unknown, args: { saleReference?: string | null, status?: CorrectionStatus | null, open?: boolean | null, limit?: number | null }, context: GraphQLContext) =>
      await guarded(async () => await SaleCorrectionsFactory(authorizedCash(context, 'read')).list(args))
  },
  Mutation: {
    requestSaleCorrection: async (_: unknown, args: { input: CorrectionInput & { reasonCode: string, reason: string, quoteHash: string, idempotencyKey: string } }, context: GraphQLContext) =>
      await guarded(async () => await corrections(context).request(args.input)),
    approveSaleCorrection: async (_: unknown, args: { input: { id: string, quoteHash: string, login?: string | null, password?: string | null, identityProof?: string | null } }, context: GraphQLContext) =>
      await guarded(async () => await corrections(context).approve(args.input)),
    rejectSaleCorrection: async (_: unknown, args: { id: string, reason: string }, context: GraphQLContext) => await guarded(async () => await corrections(context).reject(args)),
    applySaleCorrection: async (_: unknown, args: { id: string, moneyConfirmed: boolean }, context: GraphQLContext) => await guarded(async () => await corrections(context).apply(args))
  }
}
