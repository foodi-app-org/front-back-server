export function validateXp (xp: number): void {
  if (!Number.isSafeInteger(xp) || xp < 0 || xp > 1_000_000) throw new Error('REWARDS_INVALID_XP')
}
