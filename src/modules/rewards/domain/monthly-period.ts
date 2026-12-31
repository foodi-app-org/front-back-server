const BOGOTA_OFFSET = 5 * 60 * 60 * 1000

export function bogotaMonthKey (date: Date): string {
  return new Date(date.getTime() - BOGOTA_OFFSET).toISOString().slice(0, 7)
}

export function rewardsMonth (key: string): { periodStart: string; endAt: string } {
  if (typeof key !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(key)) {
    throw new Error('REWARDS_INVALID_MONTH')
  }
  const [year, month] = key.split('-').map(Number)

  return {
    periodStart: new Date(Date.UTC(year, month - 1, 1, 5)).toISOString(),
    endAt: new Date(Date.UTC(year, month, 1, 5)).toISOString()
  }
}

export function firstEligibleMonth (publishedAt: Date): string {
  const month = bogotaMonthKey(publishedAt)
  const { periodStart, endAt } = rewardsMonth(month)

  return publishedAt.toISOString() === periodStart ? month : endAt.slice(0, 7)
}
