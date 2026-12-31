import { CashError } from '@modules/cash_management/domain/services/cash-money'
import { sessionActor } from '@modules/cash_management/infrastructure/validators/cash-access'
import { LicensingError } from '@modules/licensing/domain/license'
import { LicensingServices } from '@modules/licensing/main/licensing.factory'
import {
 assertDiscountAuthority, DEFAULT_MAX_DISCOUNT_PERCENT, SALE_DISCOUNT_FORBIDDEN, SaleValidationError
} from '@modules/status_order/application/sale-pricing-policy'
import { loadMaxDiscountPercent } from '@modules/status_order/infrastructure/max-discount-percent.reader'
import { canApproveDiscount, visibilityScope } from '@shared/infrastructure/authorization/visibility-scope'
import type { GraphQLContext } from '@shared/types/context'
import { LogDanger } from '@shared/utils/logger.utils'

import {
 canClaim, type PendingSale, PendingSaleError, type PendingSaleStatus, type SavePendingSaleInput,snapshotDiscount
} from '../../../domain/pending-sale'
import { type PendingSalesEventType,publishPendingSalesActivity } from '../../../infrastructure/realtime/pending-sales-activity'
import { PendingSalesFactory } from '../../../main/factories/pending-sales.factory'

/** El comercio sale SOLO de la sesión autenticada; el usuario queda en cada escritura. */
const actorOf = (context: GraphQLContext) => {
  const actor = sessionActor(context)

  // Visibility policy: OWN only sees/operates the orders it parked or took (orders.read_all or owner = ALL).
  return { id: actor.id, storeId: actor.storeId, scope: visibilityScope(context.access, actor.storeId, 'orders') }
}
// A NEW waitlist order is a new sale (blocked like registerSalesStore); editing an existing one only within the grace.
const serviceFor = (actor: ReturnType<typeof actorOf>) =>
  PendingSalesFactory(actor.storeId, { id: actor.id, scope: actor.scope }, () => LicensingServices.license.gate(actor.storeId))
const toGraphQL = (sale: PendingSale, actorId: string) => ({
  ...sale,
  lockedByOther: sale.status === 'IN_PROGRESS' && !canClaim(sale, actorId)
})

type Write = (service: ReturnType<typeof PendingSalesFactory>, actorId: string) => Promise<PendingSale | null>

/**
 * D-12 (R1): la cortesía o el descuento por encima del umbral se bloquean al GUARDAR el pendiente, no solo al
 * cobrarlo. AMOUNT se valida al cobrar (su base exacta sale del catálogo, que aquí no se lee).
 */
const assertPendingDiscountAuthority = async (context: GraphQLContext, input: SavePendingSaleInput): Promise<void> => {
  const storeId = actorOf(context).storeId
  const { hasFree, discount } = snapshotDiscount(String(input?.snapshot ?? ''))
  const canApprove = canApproveDiscount(context.access, storeId)
  const maxPercent = !canApprove && !hasFree && discount ? await loadMaxDiscountPercent(storeId) : DEFAULT_MAX_DISCOUNT_PERCENT

  try {
    assertDiscountAuthority({ canApprove, maxPercent }, { hasFree, discount })
  } catch (error) {
    if (error instanceof SaleValidationError && error.code === SALE_DISCOUNT_FORBIDDEN) throw new PendingSaleError('SALE_DISCOUNT_FORBIDDEN', error.message)
    throw error
  }
}
const mutate = async (
  context: GraphQLContext,
  message: string,
  event: { type: PendingSalesEventType, id: string | null },
  write: Write
) => {
  try {
    const actor = actorOf(context)
    const sale = await write(serviceFor(actor), actor.id)

    // Después del commit: los demás dispositivos refrescan su lista al instante.
    await publishPendingSalesActivity(context.pubsub, {
      eventType: event.type,
      storeId: actor.storeId,
      pendingSaleId: sale?.id ?? event.id,
      ticket: sale?.ticket ?? null,
      actorId: actor.id
    })

    return { success: true, message, code: null, pendingSale: sale ? toGraphQL(sale, actor.id) : null }
  } catch (error) {
    if (error instanceof PendingSaleError || error instanceof CashError || error instanceof LicensingError) {
      return { success: false, message: error.message, code: error.code, pendingSale: null }
    }
    LogDanger(`pending sale mutation failed: ${error instanceof Error ? error.message : String(error)}`)

    return { success: false, message: 'No fue posible actualizar la lista de espera. Intenta de nuevo.', code: 'INTERNAL_ERROR', pendingSale: null }
  }
}

export const pendingSalesResolvers = {
  Query: {
    pendingSales: async (
      _: unknown,
      args: { statuses?: PendingSaleStatus[] | null, search?: string | null, limit?: number | null },
      context: GraphQLContext
    ) => {
      const actor = actorOf(context)
      const sales = await serviceFor(actor).list(args)

      return sales.map(sale => toGraphQL(sale, actor.id))
    }
  },
  Mutation: {
    savePendingSale: (_: unknown, { input }: { input: SavePendingSaleInput }, context: GraphQLContext) =>
      mutate(context, 'Orden guardada en espera', { type: 'SAVED', id: input?.id ?? null }, async (service, actorId) => {
        await assertPendingDiscountAuthority(context, input)

        return await service.save(input, actorId)
      }),
    claimPendingSale: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      mutate(context, 'Orden retomada', { type: 'CLAIMED', id }, (service, actorId) => service.claim(id, actorId)),
    setPendingSaleStatus: (_: unknown, { id, status }: { id: string, status: string }, context: GraphQLContext) =>
      mutate(context, status === 'CANCELLED' ? 'Orden cancelada' : 'Orden devuelta a la espera',
        { type: status === 'CANCELLED' ? 'CANCELLED' : 'RELEASED', id },
        (service, actorId) => service.setStatus(id, status as 'CANCELLED' | 'PENDING', actorId)),
    setPendingSaleReference: (_: unknown, { id, reference, expectedVersion }: { id: string, reference?: string | null, expectedVersion?: number | null }, context: GraphQLContext) =>
      mutate(context, 'Referencia actualizada', { type: 'REFERENCE', id }, (service, actorId) => service.setReference(id, reference ?? null, actorId, expectedVersion)),
    deletePendingSale: (_: unknown, { id }: { id: string }, context: GraphQLContext) =>
      mutate(context, 'Orden eliminada', { type: 'DELETED', id }, async (service, actorId) => { await service.remove(id, actorId)

 return null })
  }
}
