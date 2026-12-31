/**
 * Reglas temporales de los horarios de atención semanales (hora local del comercio).
 *
 * - Formato persistido: `HH:mm` o `HH:mm:ss`; se conserva tal cual para no alterar registros previos.
 * - Final exclusivo: 00:00–23:59 son 23 h 59 min. El día completo es explícito: 00:00–24:00.
 * - Un final menor que el inicio cruza la medianoche (22:00–02:00 son 4 h).
 * - Inicio igual a final no es un horario válido (el código legacy lo interpreta como cerrado).
 */
export const SECONDS_PER_DAY = 86_400

const TIME_PATTERN = /^(\d{2}):(\d{2})(?::(\d{2}))?$/

/** Hora de apertura: 00:00 a 23:59:59. */
export const START_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/
/** Hora de cierre: además admite 24:00 / 24:00:00 como fin del día. */
export const END_TIME_PATTERN = /^(?:([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?|24:00(?::00)?)$/

/** Segundos desde las 00:00; null si no es válida. `24:00` solo con `endOfDay`. */
export const parseTimeOfDay = (value: unknown, endOfDay = false): number | null => {
  if (typeof value !== 'string') return null
  const match = TIME_PATTERN.exec(value.trim())

  if (match === null) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const seconds = Number(match[3] ?? 0)

  if (hours === 24 && minutes === 0 && seconds === 0) return endOfDay ? SECONDS_PER_DAY : null
  if (hours > 23 || minutes > 59 || seconds > 59) return null

  return (hours * 3600) + (minutes * 60) + seconds
}

export interface ScheduleRange {
  start: number
  /** Final exclusivo dentro del día; menor que start si cruza la medianoche. */
  end: number
  duration: number
  overnight: boolean
}

export const resolveRange = (start: unknown, end: unknown): ScheduleRange | null => {
  const from = parseTimeOfDay(start)
  const to = parseTimeOfDay(end, true)

  if (from === null || to === null || from === to) return null
  if (to > from) return { start: from, end: to, duration: to - from, overnight: false }
  if (to === 0) return { start: from, end: SECONDS_PER_DAY, duration: SECONDS_PER_DAY - from, overnight: false }

  return { start: from, end: to, duration: SECONDS_PER_DAY - from + to, overnight: true }
}

interface DaySchedule { schDay: number, schHoSta: string, schHoEnd: string, schState: number }

const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const clock = (seconds: number): string => {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`

  return s === 0 ? base : `${base}:${String(s).padStart(2, '0')}`
}

/**
 * Solape con los días vecinos. Con un horario por día solo hay conflicto cuando un horario
 * nocturno invade la mañana del día siguiente.
 * @returns mensaje del conflicto o null
 */
export const findNeighborConflict = (
  candidate: DaySchedule,
  previous: DaySchedule | null,
  next: DaySchedule | null
): string | null => {
  const range = resolveRange(candidate.schHoSta, candidate.schHoEnd)

  if (candidate.schState !== 1 || range === null) return null
  if (range.overnight && next !== null && next.schState === 1) {
    const nextRange = resolveRange(next.schHoSta, next.schHoEnd)

    if (nextRange !== null && nextRange.start < range.end) {
      return `El horario termina a las ${clock(range.end)} del ${DAY_NAMES[next.schDay]} y ese día abre a las ${clock(nextRange.start)}.`
    }
  }
  if (previous !== null && previous.schState === 1) {
    const prevRange = resolveRange(previous.schHoSta, previous.schHoEnd)

    if (prevRange?.overnight === true && range.start < prevRange.end) {
      return `El horario del ${DAY_NAMES[previous.schDay]} termina a las ${clock(prevRange.end)} y este día abriría a las ${clock(range.start)}.`
    }
  }

  return null
}
