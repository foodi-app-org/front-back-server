/** @jest-environment node */
import {
 IDENTITY_PROOF_TTL_MS, type IdentityProofScope,IdentityProofService
} from '../infrastructure/services/identity-proof.service'

const scope: IdentityProofScope = { userId: 'u-1', action: 'APPROVE_CORRECTION', resource: 'c-1:h1', storeId: 's-1' }

describe('Prueba de identidad de un solo uso', () => {
  it('sirve una vez para lo que se confirmó', () => {
    const proofs = new IdentityProofService()
    const { proof } = proofs.issue(scope)

    expect(proofs.consume(proof, scope)).toBe(true)
    expect(proofs.consume(proof, scope)).toBe(false)
  })

  it.each([
    ['otra persona', { userId: 'u-2' }], ['otra acción', { action: 'PASSWORD' as const }],
    ['otra corrección u otra huella', { resource: 'c-1:h2' }], ['otro comercio', { storeId: 's-2' }]
  ])('no sirve para %s, y queda gastada', (_name, change) => {
    const proofs = new IdentityProofService()
    const { proof } = proofs.issue(scope)

    expect(proofs.consume(proof, { ...scope, ...change })).toBe(false)
    expect(proofs.consume(proof, scope)).toBe(false)
  })

  it('vence justo al cumplir el plazo', () => {
    let now = 1_000
    const proofs = new IdentityProofService(() => now)
    const [alive, dead] = [proofs.issue(scope).proof, proofs.issue(scope).proof]

    now += IDENTITY_PROOF_TTL_MS - 1
    expect(proofs.consume(alive, scope)).toBe(true)
    now += 1
    expect(proofs.consume(dead, scope)).toBe(false)
  })

  it('rechaza valores que no son una prueba', () => {
    const proofs = new IdentityProofService()

    for (const value of [undefined, null, '', 7, {}, 'x'.repeat(101), 'desconocida']) expect(proofs.consume(value, scope)).toBe(false)
  })
})
