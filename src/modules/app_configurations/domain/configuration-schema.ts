import { assertFinancialPolicyProposal } from '@modules/accounting/domain/financial-policy'
import {
 BUYER_DOCUMENT_COMPONENT, BUYER_DOCUMENT_KEY, parseBuyerDocument
} from '@modules/store_setup/domain/buyer-document'
import { TAX_CODES } from '@modules/taxes/domain/tax-catalog'
import { effectiveTaxActivity, TAX_ACTIVITIES } from '@modules/taxes/domain/tax-profile'
import { STORE_CURRENCY } from '@shared/utils/money-format'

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
      currency: oneOf(STORE_CURRENCY),
      numberFormat: oneOf('es-CO', 'en-US'),
      dateFormat: oneOf('DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'),
      timezone: text(64, /^[A-Za-z_]+\/[A-Za-z_]+$/),
      /** @deprecated Sin uso: el impuesto sale de la categoría (taxDefaultCode / producto.taxCode). */
      taxRate: num(0, 100),
      pricesIncludeTax: bool,
      // Módulo de impuestos (modules/taxes). taxEnabled ausente = sin definir: no se calculan impuestos y un responsable de IVA o INC no puede cobrar (H-04).
      taxEnabled: bool,
      taxActivity: oneOf(...TAX_ACTIVITIES),
      taxDefaultCode: oneOf(...TAX_CODES),
      deliveryTaxable: bool,
      requireClientOnSale: bool,
      // Aviso de cada venta (código y total) al WhatsApp del comercio. Ausente = apagado.
      whatsappSaleNotice: bool,
      maxDiscountPercent: num(0, 100),
      suggestedTipPercent: num(0, 30),
      // Sentido que la caja propone al redondear efectivo no representable: DOWN a favor del cliente
      // (ausente = DOWN), UP a favor del comercio. El cajero puede cambiarlo en cada venta.
      cashRoundingDirection: oneOf('DOWN', 'UP'),
      autoAcceptOrders: bool,
      defaultPrepTimeMinutes: int(1, 240),
      orderCancelWindowMinutes: int(0, 60),
      newOrderSound: bool,
      // Anuncios por voz del cobro en la caja (total, pago, cambio, pendiente, rechazo). Ausente = encendido.
      checkoutVoice: bool,
      lowStockThreshold: int(0, 10000),
      notifyLowStock: bool,
      trackStockMovements: bool,
      receiptPaperSize: oneOf('58', '80', 'letter'),
      receiptDensity: oneOf('compact', 'spaced'),
      receiptDivider: oneOf('dash', 'dot'),
      receiptShowClient: bool,
      receiptShowUnitPrice: bool,
      receiptShowQr: bool,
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
  // First-run /setup: "Configurar después" stops the redirect (modules/store_setup).
  StoreSetup: {
    scope: ConfigurationScope.STORE,
    keys: { dismissed: bool, usesRecipes: bool }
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
      voiceAnnouncements: bool,
      // Las mismas posiciones que admite el Toast de pkg-components.
      toastPosition: oneOf(
        'top-left', 'top-center', 'top-right',
        'center-left', 'center', 'center-right',
        'bottom-left', 'bottom-center', 'bottom-right'
      ),
      showOrderToasts: bool,
      quietHoursEnabled: bool,
      quietHoursFrom: text(5, TIME),
      quietHoursTo: text(5, TIME)
    }
  }
}

/** Valor guardado → valor vigente: antes se podía elegir otra moneda; se lee como COP. */
export const readStoredConfigurationValue = (componentName: string, key: string, value: unknown): unknown =>
  componentName === 'StoreSettings' && key === 'currency' ? STORE_CURRENCY : value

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

  if (input.componentName === 'FinancialPolicies') {
    if (input.scope !== ConfigurationScope.STORE || input.key !== 'proposal') throw new Error('La propuesta financiera solo admite alcance STORE y llave proposal')
    assertFinancialPolicyProposal(input.value)

    return
  }

  // D4: el documento del comprador es una declaración del propietario; una forma desconocida no puede quedar guardada.
  if (input.componentName === BUYER_DOCUMENT_COMPONENT) {
    if (input.scope !== ConfigurationScope.STORE || input.key !== BUYER_DOCUMENT_KEY || !parseBuyerDocument(input.value)) {
      throw new Error('La declaración sobre el documento del comprador no es válida')
    }

    return
  }

  if (input.componentName === 'QuickShortcuts') {
    if (input.scope !== ConfigurationScope.USER || !/^shortcut_[A-Za-z0-9_-]{1,108}$/.test(input.key) || input.value !== true) {
      throw new Error('El acceso rápido debe guardarse como una preferencia personal válida')
    }

    return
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

/**
 * H7: validación cruzada del estado RESULTANTE de StoreSettings (las llaves se guardan una a una).
 * Con taxEnabled=true debe poder resolverse una categoría por defecto: taxDefaultCode válido o una
 * taxActivity efectiva (configurada, o derivada del CIIU principal del perfil legal), que define el
 * default según el régimen; si no, las ventas saldrían sin impuesto sin aviso.
 */
/** País del catálogo fiscal (modules/taxes): el motor solo conoce Colombia (ONB-1). */
export const TAX_COUNTRY = 'CO'

export const assertConsistentStoreSettings = (
  values: Record<string, unknown>,
  primaryCiiu: string | null = null,
  /** R4.08: país de la tienda (ISO-2); undefined = no consultado (scope no STORE), null = sin país. */
  country?: string | null
): void => {
  if (values.taxEnabled !== true) return
  if (country !== undefined && country !== TAX_COUNTRY) {
    throw new Error('Los impuestos solo están disponibles para comercios en Colombia: registra el país de la tienda')
  }
  if (isTaxResolvableFromSettings(values)) return
  // Actividad efectiva: taxActivity explícito o derivada del CIIU principal del comercio.
  if (effectiveTaxActivity(values.taxActivity, primaryCiiu).activity !== null) return
  throw new Error('Para activar impuestos registra la actividad económica (CIIU) del comercio, o define la actividad fiscal (taxActivity) o la categoría por defecto (taxDefaultCode)')
}

/** true si StoreSettings ya resuelve la categoría sin consultar el perfil legal. */
export const isTaxResolvableFromSettings = (values: Record<string, unknown>): boolean =>
  (TAX_CODES as readonly unknown[]).includes(values.taxDefaultCode) ||
  (TAX_ACTIVITIES as readonly unknown[]).includes(values.taxActivity)
