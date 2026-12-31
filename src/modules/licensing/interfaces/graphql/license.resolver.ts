import { GraphQLContext } from '@shared/types/context'
import { GraphQLError } from 'graphql'

import { LicensingError } from '../../domain/license'
import { LicensingServices } from '../../main/licensing.factory'

const CODES: Record<LicensingError['code'], string> = {
  LICENSE_REQUIRED: 'LICENSE_REQUIRED',
  BILLING_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INVALID_STATE: 'BAD_USER_INPUT',
  FORBIDDEN: 'FORBIDDEN',
  CONFLICT: 'CONFLICT',
  NOT_FOUND: 'NOT_FOUND',
  RATE_LIMITED: 'RATE_LIMITED'
}
/** Licensing errors keep their message (customer-facing); anything else is logged and hidden. */
const run = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof LicensingError) throw new GraphQLError(error.message, { extensions: { code: CODES[error.code] } })
    console.error(`${label}:`, error)
    throw new GraphQLError('No fue posible consultar la suscripción', { extensions: { code: 'INTERNAL_SERVER_ERROR' } })
  }
}
const storeOf = (context: GraphQLContext): string => {
  const idStore = context?.restaurant ?? ''

  if (!idStore) throw new GraphQLError('Comercio no encontrado', { extensions: { code: 'FORBIDDEN' } })

  return idStore
}
const license = () => LicensingServices.license

export const licenseResolvers = {
  Query: {
    licenseStatus: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await run('licenseStatus', async () => await license().status(storeOf(context), { isOwner: Boolean(context.access?.isOwner), userId: context.access?.userId ?? null })),
    licensePlans: async () => await run('licensePlans', async () => (await license().plans()).map(p => ({
      priceId: p.priceId, planCode: p.planCode, planName: p.planName, label: p.label, frequency: p.frequency,
      intervalUnit: p.interval?.unit ?? 'MONTH', intervalCount: p.interval?.count ?? 1,
      amountCents: p.amountCents, currency: p.currency, monthlyEquivalentCents: p.monthlyEquivalentCents,
      savingsCents: p.savingsCents ?? null, features: Array.isArray(p.features) ? p.features : []
    }))),
    licenseCheckoutAttempt: async (_: unknown, args: { attemptId: string }, context: GraphQLContext) =>
      await run('licenseCheckoutAttempt', async () => await license().attempt(storeOf(context), String(args.attemptId))),
    licenseRenewal: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await run('licenseRenewal', async () => await license().renewal(storeOf(context)))
  },
  Mutation: {
    startLicenseCheckout: async (_: unknown, args: { priceId: string, idempotencyKey: string }, context: GraphQLContext) =>
      await run('startLicenseCheckout', async () => await license().checkout(storeOf(context), String(args.priceId), String(args.idempotencyKey))),
    setLicenseRenewal: async (_: unknown, args: { renew: boolean, idempotencyKey: string }, context: GraphQLContext) =>
      await run('setLicenseRenewal', async () => await license().setRenewal(storeOf(context), args.renew === true, String(args.idempotencyKey))),
    refreshLicense: async (_: unknown, __: unknown, context: GraphQLContext) =>
      await run('refreshLicense', async () => {
        const idStore = storeOf(context)

        await license().refresh(idStore)

        return await license().status(idStore, { isOwner: true })
      })
  }
}
