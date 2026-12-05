import { GraphQLError } from 'graphql'
import type { GraphQLContext } from '../../types/context'

/**
 * Commercial availability of a feature, separate from RBAC. An operation listed here runs only
 * when its RBAC policy passed AND the active store holds the feature. Holding a feature never
 * grants a permission the user does not have.
 */
export const FEATURE_GATES: Readonly<Record<string, string>> = Object.freeze({
  linkWhatsappSession: 'whatsapp.access',
  reconnectWhatsappSession: 'whatsapp.access',
  sendStoreWhatsappMessage: 'whatsapp.access',
  sendStoreWhatsappCampaign: 'whatsapp.access',
  importStoreWhatsappContacts: 'whatsapp.access',
  storeWhatsappContacts: 'whatsapp.access',
  whatsappRecipients: 'whatsapp.access',
  inviteEmployee: 'employees.invite',
  resendEmployeeInvitation: 'employees.invite'
})

export type FeatureDecision =
  | { allowed: true }
  | { allowed: false; state: string; title?: string; description?: string; requirement?: string; actionHref?: string }

export type FeatureAccessChecker = (storeId: string, featureKey: string) => Promise<FeatureDecision>

let checker: FeatureAccessChecker | null = null

/** The Rewards module registers the implementation; without one, gates are open (feature not managed). */
export const registerFeatureAccessChecker = (next: FeatureAccessChecker | null): void => { checker = next }

export const enforceFeatureGate = async (operation: string, context: GraphQLContext): Promise<void> => {
  const feature = FEATURE_GATES[operation]
  if (!feature || !checker) return
  const storeId = (context as { access?: { idStore?: string } })?.access?.idStore
  if (!storeId) return // the RBAC policy already required a store for every gated operation
  const decision = await checker(storeId, feature)
  if (decision.allowed) return
  throw new GraphQLError(decision.description ?? 'Esta funcionalidad aún no está disponible para tu comercio.', {
    extensions: {
      code: 'FEATURE_LOCKED', feature, state: decision.state,
      title: decision.title ?? null, requirement: decision.requirement ?? null, actionHref: decision.actionHref ?? null
    }
  })
}
