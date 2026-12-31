import { createHash, randomBytes } from 'node:crypto'

import type { IdentityProofAction } from '../../domain/identity-proof'

/** Lo que la persona confirmó: la prueba no sirve para otra acción, otro recurso ni otro comercio. */
export interface IdentityProofScope {
  userId: string
  action: IdentityProofAction
  resource: string
  storeId: string | null
}

export const IDENTITY_PROOF_TTL_MS = 2 * 60_000
const MAX_PROOFS = 2_000
const hash = (token: string): string => createHash('sha256').update(token).digest('hex')

/**
 * Confirmación reciente de identidad con Google, de un solo uso. Vive en memoria, como las transacciones del broker: las
 * atiende el mismo proceso, y si se reinicia la persona solo tiene que confirmar otra vez.
 */
export class IdentityProofService {
  private readonly proofs = new Map<string, IdentityProofScope & { expiresAt: number }>()

  constructor (private readonly now: () => number = () => Date.now()) {}

  issue (scope: IdentityProofScope): { proof: string, expiresAt: string } {
    this.prune()
    if (this.proofs.size >= MAX_PROOFS) throw new Error('Hay demasiadas confirmaciones pendientes. Intenta nuevamente.')
    const proof = randomBytes(32).toString('base64url')
    const expiresAt = this.now() + IDENTITY_PROOF_TTL_MS

    this.proofs.set(hash(proof), { ...scope, expiresAt })

    return { proof, expiresAt: new Date(expiresAt).toISOString() }
  }

  /** Síncrono: de dos peticiones simultáneas con la misma prueba, solo una la recibe. Presentarla la gasta siempre. */
  consume (proof: unknown, scope: IdentityProofScope): boolean {
    if (typeof proof !== 'string' || !proof || proof.length > 100) return false
    const key = hash(proof)
    const saved = this.proofs.get(key)

    if (!saved) return false
    this.proofs.delete(key)

    return saved.expiresAt > this.now() && saved.userId === scope.userId && saved.action === scope.action &&
      saved.resource === scope.resource && saved.storeId === scope.storeId
  }

  private prune (): void {
    for (const [key, { expiresAt }] of this.proofs) if (expiresAt <= this.now()) this.proofs.delete(key)
  }
}

export const identityProofs = new IdentityProofService()
