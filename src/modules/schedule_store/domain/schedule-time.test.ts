import { findNeighborConflict, parseTimeOfDay, resolveRange, SECONDS_PER_DAY } from './schedule-time'

const day = (schDay: number, schHoSta: string, schHoEnd: string, schState = 1) => ({ schDay, schHoSta, schHoEnd, schState })

describe('schedule-time', () => {
  it.each([
    ['08:00', '12:30', (4 * 3600) + 1800],
    ['08:15', '08:45', 1800],
    ['08:00:30', '08:01:15', 45],
    ['22:00', '02:00', 4 * 3600],
    ['00:00', '24:00', SECONDS_PER_DAY],
    ['00:00', '23:59', (23 * 3600) + (59 * 60)]
  ])('%s a %s dura %i s', (start, end, seconds) => {
    expect(resolveRange(start, end)?.duration).toBe(seconds)
  })

  it('inicio igual a final no es un horario', () => {
    expect(resolveRange('00:00', '00:00')).toBeNull()
  })

  it('24:00 solo como cierre', () => {
    expect(parseTimeOfDay('24:00')).toBeNull()
    expect(parseTimeOfDay('24:00', true)).toBe(SECONDS_PER_DAY)
  })

  it('conflicto cuando un nocturno invade la mañana siguiente, en ambos sentidos', () => {
    expect(findNeighborConflict(day(1, '22:00', '03:00'), null, day(2, '02:00', '10:00'))).toMatch(/termina a las 03:00 del martes/)
    expect(findNeighborConflict(day(2, '02:00', '10:00'), day(1, '22:00', '03:00'), null)).toMatch(/lunes termina a las 03:00/)
    expect(findNeighborConflict(day(1, '22:00', '02:00'), null, day(2, '02:00', '10:00'))).toBeNull()
    expect(findNeighborConflict(day(1, '22:00', '03:00'), null, day(2, '02:00', '10:00', 0))).toBeNull()
    expect(findNeighborConflict(day(6, '23:00', '01:00'), null, day(0, '00:30', '09:00'))).toMatch(/domingo/)
  })
})

