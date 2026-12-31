import { storeScheduleSchema } from './create-schedule-store.validator'

describe('storeScheduleSchema', () => {
  const base = { idStore: 'store', schDay: 1, schState: 1 }

  it.each([
    ['08:00', '17:00'], ['13:45:30', '18:15:45'], ['00:00', '24:00'], ['00:00:00', '24:00:00'], ['22:00', '02:00']
  ])('acepta %s – %s', (schHoSta, schHoEnd) => {
    expect(storeScheduleSchema.validate({ ...base, schHoSta, schHoEnd }).error).toBeUndefined()
  })
  it.each([
    ['24:00', '08:00'], ['08:00', '24:01'], ['8:00', '17:00'], ['08:00:60', '17:00'], ['08:00', '25:00']
  ])('rechaza %s – %s', (schHoSta, schHoEnd) => {
    expect(storeScheduleSchema.validate({ ...base, schHoSta, schHoEnd }).error).toBeDefined()
  })
})
