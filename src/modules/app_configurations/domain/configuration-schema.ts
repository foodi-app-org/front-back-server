import { ConfigurationScope } from './entities/app-configuration.entity'

/**
 * Server-side contract for configuration values.
 *
 * Known components (the settings screens) are validated key by key: unknown
 * keys, wrong types and out-of-range values are rejected. Other components
 * (UI state such as table layouts) are accepted with generic limits only.
 */

type Rule =
  | { type: 'boolean' }
  | { type: 'number', min: number, max: number, integer?: boolean }
  | { type: 'string', maxLength: number, pattern?: RegExp }
  | { type: 'enum', values: readonly string[] }

const bool: Rule = { type: 'boolean' }
const int = (min: number, max: number): Rule => ({ type: 'number', min, max, integer: true })
const num = (min: number, max: number): Rule => ({ type: 'number', min, max })
const oneOf = (...values: string[]): Rule => ({ type: 'enum', values })
const text = (maxLength: number, pattern?: RegExp): Rule => ({ type: 'string', maxLength, pattern })

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const ROUTE = /^\/[a-z0-9/_-]*$/i

export const CONFIGURATION_SCHEMAS: Record<string, { scope: ConfigurationScope, keys: Record<string, Rule> }> = {
  StoreSettings: {
    scope: ConfigurationScope.STORE,
    keys: {
      currency: oneOf('COP', 'USD', 'MXN', 'PEN', 'EUR'),
      numberFormat: oneOf('es-CO', 'en-US'),
      dateFormat: oneOf('DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'),
      timezone: text(64, /^[A-Za-z_]+\/[A-Za-z_]+$/),
      taxRate: num(0, 100),
      pricesIncludeTax: bool,
      requireClientOnSale: bool,
      maxDiscountPercent: num(0, 100),
      suggestedTipPercent: num(0, 30),
      autoAcceptOrders: bool,
      defaultPrepTimeMinutes: int(1, 240),
      orderCancelWindowMinutes: int(0, 60),
      newOrderSound: bool,
      lowStockThreshold: int(0, 10000),
      notifyLowStock: bool,
      trackStockMovements: bool,
      receiptShowLogo: bool,
      receiptAutoPrint: bool,
      receiptCopies: int(1, 5),
      receiptHeader: text(200),
      receiptFooter: text(200),
      cashRequireOpening: bool,
      cashBlindClose: bool,
      cashMaxDifference: num(0, 1_000_000_000)
    }
  },
  UserPreferences: {
    scope: ConfigurationScope.USER,
    keys: {
      language: oneOf('es', 'en'),
      startPage: text(80, ROUTE),
      fontScale: oneOf('sm', 'md', 'lg', 'xl'),
      density: oneOf('comfortable', 'compact'),
      reduceMotion: bool,
      tablePageSize: oneOf('10', '20', '50', '100'),
      confirmBeforeDelete: bool,
      keyboardShortcuts: bool,
      soundEnabled: bool,
      soundVolume: int(0, 100),
      toastPosition: oneOf('top-right', 'top-left', 'bottom-right'),
      showOrderToasts: bool,
      quietHoursEnabled: bool,
      quietHoursFrom: text(5, TIME),
      quietHoursTo: text(5, TIME)
    }
  }
}

/** Generic limits for components without a schema. */
export const MAX_SERIALIZED_VALUE_BYTES = 16 * 1024
const NAME = /^[A-Za-z0-9_.:-]{1,120}$/

const checkRule = (rule: Rule, value: unknown): string | null => {
  switch (rule.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'debe ser verdadero o falso'
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'debe ser un número'
      if (rule.integer && !Number.isInteger(value)) return 'debe ser un número entero'
      if (value < rule.min || value > rule.max) return `debe estar entre ${rule.min} y ${rule.max}`
      return null
    case 'string':
      if (typeof value !== 'string') return 'debe ser un texto'
      if (value.length > rule.maxLength) return `admite máximo ${rule.maxLength} caracteres`
      if (rule.pattern && !rule.pattern.test(value)) return 'tiene un formato inválido'
      return null
    case 'enum':
      return typeof value === 'string' && rule.values.includes(value) ? null : 'no es una opción válida'
  }
}

/**
 * Throws a user-facing error when the value does not honor the contract.
 */
export const assertValidConfigurationValue = (input: {
  scope: ConfigurationScope
  componentName: string
  key: string
  value: unknown
}): void => {
  if (!NAME.test(input.componentName) || !NAME.test(input.key)) {
    throw new Error('El nombre del componente o la llave de configuración no es válido')
  }

  let serialized: string | undefined
  try {
    serialized = JSON.stringify(input.value)
  } catch {
    serialized = undefined
  }
  if (serialized === undefined) {
    throw new Error('El valor de configuración no es válido')
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_SERIALIZED_VALUE_BYTES) {
    throw new Error('El valor de configuración es demasiado grande')
  }

  const schema = CONFIGURATION_SCHEMAS[input.componentName]
  if (!schema) return

  if (schema.scope !== input.scope) {
    throw new Error(`${input.componentName} solo admite el alcance ${schema.scope}`)
  }

  const rule = schema.keys[input.key]
  if (!rule) {
    throw new Error(`La llave ${input.key} no existe en ${input.componentName}`)
  }

  const problem = checkRule(rule, input.value)
  if (problem) {
    throw new Error(`El valor de ${input.key} ${problem}`)
  }
}
