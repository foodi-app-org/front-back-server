export type RewardLevel = {
  name: string
  minXp: string
  color: string
  icon: 'badge' | 'star' | 'goal' | 'promo'
}
const icons = new Set<RewardLevel['icon']>(['badge', 'star', 'goal', 'promo'])

/** Names and thresholds are supplied by the published configuration. */
export function normalizeLevels(input: readonly RewardLevel[]): RewardLevel[] {
  if (!Array.isArray(input) || !input.length || input.length > 20) throw new Error('REWARDS_INVALID_LEVELS')
  const levels = input.map(row => {
    const name = typeof row?.name === 'string' ? row.name.trim() : ''

    if (!name || name.length > 60 || typeof row.minXp !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(row.minXp) ||
      typeof row.color !== 'string' || !/^#[a-f\d]{6}$/i.test(row.color) || !icons.has(row.icon)) {
      throw new Error('REWARDS_INVALID_LEVELS')
    }

    return { name, minXp: row.minXp, color: row.color.toLowerCase(), icon: row.icon }
  }).sort((a, b) => a.minXp.length - b.minXp.length || a.minXp.localeCompare(b.minXp, 'en'))

  if (new Set(levels.map(level => level.name.toLocaleLowerCase('es'))).size !== levels.length ||
      new Set(levels.map(level => level.minXp)).size !== levels.length) throw new Error('REWARDS_DUPLICATE_LEVEL')

  return levels
}

export function projectLevel(levels: readonly RewardLevel[], balance: string) {
  const xp = BigInt(balance)
  const next = levels.findIndex(level => BigInt(level.minXp) > xp)
  const index = next === -1 ? levels.length : next

  return {
    current: levels[index - 1] ?? null,
    next: levels[index] ?? null,
    remainingXp: levels[index] ? (BigInt(levels[index].minXp) - xp).toString() : null
  }
}
