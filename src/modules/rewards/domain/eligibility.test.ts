import {
 ELIGIBILITY_POLICY_V1,eligibilityState, nextEligibility, shouldVest
} from './eligibility'

const at = (iso: string) => new Date(iso)
const fresh = { vestedAt: null, backedSince: '2026-12-01T00:00:00.000Z', unbackedSince: null }
const none = { effectiveSales: 1, activeDays: 1 }

describe('eligibility policy v1', () => {
  it('derives the state lazily from stored timestamps', () => {
    expect(eligibilityState(fresh, at('2026-12-02T00:00:00Z'))).toBe('PROVISIONAL')
    expect(eligibilityState({ ...fresh, vestedAt: '2026-12-02T00:00:00Z', unbackedSince: '2026-12-03T00:00:00Z' }, at('2027-01-01T00:00:00Z'))).toBe('UNLOCKED')
    const lost = { ...fresh, backedSince: null, unbackedSince: '2026-12-05T10:00:00.000Z' }

    expect(eligibilityState(lost, at('2026-12-07T09:59:59.999Z'))).toBe('GRACE_PERIOD')
    expect(eligibilityState(lost, at('2026-12-07T10:00:00.000Z'))).toBe('RESTRICTED')
  })

  it('a single sale, a single refund or a single 100% discount sale never vests nor restricts by itself', () => {
    expect(shouldVest(fresh, { effectiveSales: 1, activeDays: 1 }, at('2026-12-02T00:00:00Z'))).toBe(false)
    expect(shouldVest(fresh, { effectiveSales: 50, activeDays: 1 }, at('2026-12-02T00:00:00Z'))).toBe(false) // same-day burst
    expect(shouldVest(fresh, { effectiveSales: 3, activeDays: 2 }, at('2026-12-02T00:00:00Z'))).toBe(true)
    expect(shouldVest(fresh, none, at('2026-12-31T00:00:00Z'))).toBe(true) // 30 days backed
    expect(nextEligibility(fresh, false, none, at('2026-12-02T00:00:00Z')).kind).toBe('BACKING_LOST') // grace first, never immediate block
  })

  it('is idempotent: replaying the same facts yields no transition', () => {
    const now = at('2026-12-05T12:00:00.000Z')
    const lost = nextEligibility(fresh, false, none, now)

    expect(lost).toEqual({ kind: 'BACKING_LOST', patch: { unbackedSince: now.toISOString(), backedSince: null } })
    const after = { ...fresh, ...(lost.kind === 'BACKING_LOST' ? lost.patch : {}) }

    expect(nextEligibility(after, false, none, now).kind).toBe('NONE')
    const back = nextEligibility(after, true, none, now)

    expect(back.kind).toBe('BACKING_RESTORED')
    expect(nextEligibility({ ...after, ...(back.kind === 'BACKING_RESTORED' ? back.patch : {}) }, true, none, now).kind).toBe('NONE')
  })

  it('ignores unknown backing and vested benefits', () => {
    expect(nextEligibility(fresh, null, none, at('2026-12-05T00:00:00Z')).kind).toBe('NONE')
    expect(nextEligibility({ ...fresh, vestedAt: '2026-12-02T00:00:00Z' }, false, none, at('2026-12-05T00:00:00Z')).kind).toBe('NONE')
  })

  it('restarting the vesting clock: a restored backing does not inherit the old start', () => {
    const lost = { vestedAt: null, backedSince: null, unbackedSince: '2026-11-01T00:00:00.000Z' }
    const now = at('2026-12-05T00:00:00.000Z')

    expect(nextEligibility(lost, true, none, now)).toEqual({ kind: 'BACKING_RESTORED', patch: { unbackedSince: null, backedSince: now.toISOString() } })
    expect(ELIGIBILITY_POLICY_V1.graceHours).toBe(48)
  })
})
