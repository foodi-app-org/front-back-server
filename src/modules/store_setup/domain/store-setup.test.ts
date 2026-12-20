import { buildStoreSetupStatus, StoreSetupSnapshot } from './store-setup'

const empty: StoreSetupSnapshot = {
  activeSchedules: 0, customSchedules: 0, scheduleOpenAll: false, categories: 0, activeProducts: 0,
  hasLogo: false, hasPhone: false, hasAddress: false, tables: 0, dismissed: false, usesRecipes: null
}
const step = (status: ReturnType<typeof buildStoreSetupStatus>, key: string) => status.steps.find(s => s.key === key)!

describe('buildStoreSetupStatus', () => {
  it('new store: required steps pending', () => {
    const status = buildStoreSetupStatus(empty)
    expect(status.requiredComplete).toBe(false)
    expect(status.completed).toBe(0)
    expect(status.steps.filter(s => s.required).map(s => s.key)).toEqual(['schedules', 'categories', 'products'])
  })

  it('schedule, category and product complete the required steps; optional ones do not block', () => {
    const status = buildStoreSetupStatus({ ...empty, activeSchedules: 7, categories: 1, activeProducts: 3 })
    expect(status.requiredComplete).toBe(true)
    expect(step(status, 'storeProfile').done).toBe(false)
    expect(step(status, 'tables').done).toBe(false)
  })

  it('the seeded week counts as configured but is flagged as default', () => {
    expect(step(buildStoreSetupStatus({ ...empty, activeSchedules: 7 }), 'schedules')).toMatchObject({ done: true, isDefault: true })
    expect(step(buildStoreSetupStatus({ ...empty, activeSchedules: 7, customSchedules: 1 }), 'schedules')).toMatchObject({ done: true, isDefault: false })
    expect(step(buildStoreSetupStatus({ ...empty, scheduleOpenAll: true }), 'schedules').isDefault).toBe(false)
    expect(step(buildStoreSetupStatus(empty), 'schedules')).toMatchObject({ done: false, isDefault: false })
  })

  it('"open all day" counts as schedules configured', () => {
    expect(step(buildStoreSetupStatus({ ...empty, scheduleOpenAll: true }), 'schedules').done).toBe(true)
  })

  it('lists what the store profile is missing', () => {
    expect(step(buildStoreSetupStatus({ ...empty, hasPhone: true }), 'storeProfile').missing).toEqual(['logo', 'address'])
    expect(step(buildStoreSetupStatus({ ...empty, hasLogo: true, hasPhone: true, hasAddress: true }), 'storeProfile').missing).toEqual([])
    expect(step(buildStoreSetupStatus(empty), 'products').missing).toEqual([])
  })

  it('store profile needs logo, phone and address', () => {
    const partial = buildStoreSetupStatus({ ...empty, hasLogo: true, hasPhone: true })
    expect(step(partial, 'storeProfile')).toMatchObject({ done: false, count: 2 })
    expect(step(buildStoreSetupStatus({ ...empty, hasLogo: true, hasPhone: true, hasAddress: true }), 'storeProfile').done).toBe(true)
  })

  it('carries the dismissed flag', () => {
    expect(buildStoreSetupStatus({ ...empty, dismissed: true }).dismissed).toBe(true)
  })

  it('carries the recipes answer: null until answered', () => {
    expect(buildStoreSetupStatus(empty).usesRecipes).toBeNull()
    expect(buildStoreSetupStatus({ ...empty, usesRecipes: false }).usesRecipes).toBe(false)
  })
})
