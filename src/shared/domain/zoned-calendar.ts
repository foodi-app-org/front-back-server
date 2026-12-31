/**
 * Calendar boundaries of a business time zone as UTC instants (any IANA zone, DST included), so
 * period aggregates can bucket stored UTC instants in SQL without moving rows to JavaScript.
 */

/** Offset (ms) of `timeZone` at the UTC instant `ms`: local wall clock − UTC. */
export function zoneOffsetMs (ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
  }).formatToParts(new Date(ms))
  const get = (type: string): number => Number(parts.find(part => part.type === type)?.value)
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))

  return wall - Math.floor(ms / 1000) * 1000
}

/** UTC instant of the local wall-clock time (first valid instant when it falls in a DST gap). */
export function zonedWallToUtcMs (year: number, monthIndex: number, day: number, timeZone: string): number {
  const wall = Date.UTC(year, monthIndex, day)
  let guess = wall - zoneOffsetMs(wall, timeZone)

  for (let i = 0; i < 3; i++) {
    const next = wall - zoneOffsetMs(guess, timeZone)

    if (next === guess) break
    guess = next
  }

  return guess
}

/** Starts of the 12 months of `year` in `timeZone` plus the start of the next year (13 UTC instants). */
export function zonedMonthStartsMs (year: number, timeZone: string): number[] {
  return Array.from({ length: 13 }, (_, month) => zonedWallToUtcMs(year, month, 1, timeZone))
}
