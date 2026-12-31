/**
 * First-run setup of a store: which basics are configured.
 * Required steps gate the redirect to /setup; optional steps are only suggested.
 */
export type StoreSetupStepKey = 'schedules' | 'categories' | 'products' | 'taxes' | 'storeProfile' | 'tables'

export interface StoreSetupSnapshot {
  /** Every active schedule, the tenant seed included. */
  activeSchedules: number
  /** Active schedules created or edited by a user (not the untouched seed). */
  customSchedules: number
  scheduleOpenAll: boolean
  categories: number
  activeProducts: number
  hasLogo: boolean
  hasPhone: boolean
  hasAddress: boolean
  tables: number
  /** Someone chose whether the store charges taxes; «no» counts as defined. */
  taxDefined: boolean
  /** The owner declared which document the buyer gets, or the store issues it with this app. */
  buyerDocumentDeclared: boolean
  hasSales: boolean
  dismissed: boolean
  /** Merchant's answer to «¿manejas recetas?»; null while unanswered. */
  usesRecipes: boolean | null
}

export interface StoreSetupStep {
  key: StoreSetupStepKey
  done: boolean
  required: boolean
  count: number
  /** Done only thanks to the tenant seed (schedules: open 24 h every day); the merchant may keep or edit it. */
  isDefault: boolean
  /** What is still empty (storeProfile: logo, phone, address; taxes: taxDecision, buyerDocument). */
  missing: StoreSetupMissing[]
}

export type StoreSetupMissing = 'logo' | 'phone' | 'address' | 'taxDecision' | 'buyerDocument'

export interface StoreSetupStatus {
  steps: StoreSetupStep[]
  requiredComplete: boolean
  completed: number
  total: number
  dismissed: boolean
  /** null while the merchant has not answered; false hides /purchases/recipes. */
  usesRecipes: boolean | null
}

export const buildStoreSetupStatus = (s: StoreSetupSnapshot): StoreSetupStatus => {
  const profileCount = [s.hasLogo, s.hasPhone, s.hasAddress].filter(Boolean).length
  const profileMissing = ([['logo', s.hasLogo], ['phone', s.hasPhone], ['address', s.hasAddress]] as const)
    .filter(([, present]) => !present).map(([key]) => key)
  const taxMissing = ([['taxDecision', s.taxDefined], ['buyerDocument', s.buyerDocumentDeclared]] as const)
    .filter(([, present]) => !present).map(([key]) => key)
  // The seeded week (00:00–23:59) is a valid choice: the store is open all the time.
  const defaultSchedules = !s.scheduleOpenAll && s.activeSchedules > 0 && s.customSchedules === 0
  const steps: StoreSetupStep[] = [
    { key: 'schedules', required: true, count: s.activeSchedules, done: s.scheduleOpenAll || s.activeSchedules > 0, isDefault: defaultSchedules, missing: [] },
    { key: 'categories', required: true, count: s.categories, done: s.categories > 0, isDefault: false, missing: [] },
    { key: 'products', required: true, count: s.activeProducts, done: s.activeProducts > 0, isDefault: false, missing: [] },
    // Optional once the store sells: it must not be locked out; register-sale rejects only the undefined responsible one.
    { key: 'taxes', required: !s.hasSales, count: 2 - taxMissing.length, done: taxMissing.length === 0, isDefault: false, missing: taxMissing },
    { key: 'storeProfile', required: false, count: profileCount, done: profileCount === 3, isDefault: false, missing: profileMissing },
    { key: 'tables', required: false, count: s.tables, done: s.tables > 0, isDefault: false, missing: [] }
  ]

  return {
    steps,
    requiredComplete: steps.every(step => !step.required || step.done),
    completed: steps.filter(step => step.done).length,
    total: steps.length,
    dismissed: s.dismissed,
    usesRecipes: s.usesRecipes
  }
}

export interface StoreSetupReader {
  snapshot(idStore: string): Promise<StoreSetupSnapshot>
}

/** Persists "Configurar después" for the whole store. */
export interface StoreSetupWriter {
  dismiss(idStore: string, actorId: string): Promise<void>
  setUsesRecipes(idStore: string, actorId: string, value: boolean): Promise<void>
}

export const STORE_SETUP_DISMISSED_KEY = 'dismissed'

export const STORE_SETUP_USES_RECIPES_KEY = 'usesRecipes'

export const STORE_SETUP_COMPONENT = 'StoreSetup'
