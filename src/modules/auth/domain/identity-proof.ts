export const IDENTITY_PROOF_ACTIONS = ['APPROVE_CORRECTION', 'PASSWORD'] as const
export type IdentityProofAction = typeof IDENTITY_PROOF_ACTIONS[number]

export const isIdentityProofAction = (value: unknown): value is IdentityProofAction =>
  IDENTITY_PROOF_ACTIONS.includes(value as IdentityProofAction)
