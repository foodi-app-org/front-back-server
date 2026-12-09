/**
 * Operational chart of accounts for a store.
 *
 * Business logic never depends on account CODES: it posts to CONCEPTS, and a
 * per-tenant mapping (accounting_mappings) resolves each concept to an account.
 * Codes and names below are only the default seed for new stores and can be
 * changed by an administrator. They follow a familiar numbering for operational
 * bookkeeping; they do not certify compliance with any tax or legal framework.
 */
export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'COST', 'EXPENSE'] as const
export type AccountType = typeof ACCOUNT_TYPES[number]

export type NormalSide = 'DEBIT' | 'CREDIT'

export const BASE_CONCEPTS = [
  // Where collected money lands, by payment kind.
  'COLLECTION_CASH',
  'COLLECTION_CARD',
  'COLLECTION_BANK_TRANSFER',
  'COLLECTION_DIGITAL_WALLET',
  'COLLECTION_OTHER',
  // Cash custody.
  'CASH_SAFE',
  'CASH_IN_TRANSIT',
  // Revenue and its counterparts.
  'SALES_REVENUE',
  'SALES_RETURNS',
  'DELIVERY_REVENUE',
  // Money that belongs to others.
  'TIPS_PAYABLE',
  'THIRD_PARTY_PAYABLE',
  'UNCLASSIFIED_CHARGES',
  // Taxes collected on sales (TAX-2.4): liabilities, never revenue.
  'TAX_PAYABLE_VAT',
  'TAX_PAYABLE_INC',
  'ACCOUNTS_PAYABLE',
  // R7.02: anticipos entregados a proveedores sin compra registrada.
  'SUPPLIER_ADVANCES',
  // Expenses.
  'OPERATING_EXPENSES',
  'CASH_OVER_SHORT',
  // C10: sobrantes de caja como ingreso no operacional (antes reducían el gasto de faltantes).
  'CASH_SURPLUS',
  'CASH_ROUNDING'
] as const

export const VALUATION_CONCEPTS = ['INVENTORY', 'COST_OF_SALES'] as const

/** Every posting rule addresses one of these concepts, never an account code. */
export const CONCEPTS = [...BASE_CONCEPTS, ...VALUATION_CONCEPTS] as const
export type Concept = typeof CONCEPTS[number]

export interface DefaultAccount {
  key: string
  code: string
  name: string
  type: AccountType
}

/**
 * C10 (2026-12-05): semilla reorganizada con referencia al PUC del Decreto 2650 de 1993. Solo aplica a
 * comercios nuevos: `seed` identifica las cuentas por `key`, así que un comercio existente conserva sus
 * códigos y mapeos, y solo recibe las cuentas cuya `key` aún no tiene. Los códigos son una propuesta
 * operativa pendiente de validar con el contador del comercio.
 */
export const DEFAULT_ACCOUNTS: readonly DefaultAccount[] = [
  { key: 'CASH', code: '1105', name: 'Caja general', type: 'ASSET' },
  { key: 'CASH_SAFE', code: '11050502', name: 'Caja fuerte y tesorería', type: 'ASSET' },
  { key: 'CASH_IN_TRANSIT', code: '11050503', name: 'Efectivo en traslado', type: 'ASSET' },
  { key: 'BANK', code: '1110', name: 'Bancos', type: 'ASSET' },
  // Cobros con tarjeta, transferencia o billetera que el adquirente aún no liquida: un deudor, no un ingreso por cobrar.
  { key: 'PENDING_SETTLEMENT', code: '138095', name: 'Fondos pendientes de liquidación', type: 'ASSET' },
  { key: 'ACCOUNTS_RECEIVABLE', code: '1305', name: 'Cuentas por cobrar a clientes', type: 'ASSET' },
  { key: 'SUPPLIER_ADVANCES', code: '1330', name: 'Anticipos y avances a proveedores', type: 'ASSET' },
  // Retenciones que practica el adquirente o el cliente (anticipos de impuestos); aún sin regla de contabilización.
  { key: 'WITHHOLDING_INCOME_TAX', code: '135515', name: 'Retención en la fuente', type: 'ASSET' },
  { key: 'WITHHOLDING_VAT', code: '135517', name: 'Impuesto a las ventas retenido', type: 'ASSET' },
  { key: 'WITHHOLDING_ICA', code: '135518', name: 'Impuesto de industria y comercio retenido', type: 'ASSET' },
  { key: 'INVENTORY', code: '1435', name: 'Inventario de mercancías', type: 'ASSET' },
  { key: 'ACCOUNTS_PAYABLE', code: '2205', name: 'Proveedores', type: 'LIABILITY' },
  // Dinero de terceros (propinas del personal, domicilios de un tercero): ingresos recibidos para terceros.
  { key: 'TIPS_PAYABLE', code: '28150501', name: 'Propinas recibidas para terceros', type: 'LIABILITY' },
  { key: 'THIRD_PARTY_PAYABLE', code: '28150502', name: 'Domicilios recaudados para terceros', type: 'LIABILITY' },
  { key: 'TAXES_PAYABLE', code: '2408', name: 'IVA por pagar', type: 'LIABILITY' },
  // Cuenta del impuesto al consumo por defecto: PENDIENTE de validar con contador (configurable por tenant).
  { key: 'INC_PAYABLE', code: '2495', name: 'Impuesto al consumo por pagar', type: 'LIABILITY' },
  { key: 'CUSTOMER_ADVANCES', code: '2805', name: 'Anticipos de clientes', type: 'LIABILITY' },
  { key: 'UNCLASSIFIED_CHARGES', code: '2895', name: 'Cargos cobrados por clasificar', type: 'LIABILITY' },
  { key: 'CAPITAL', code: '3105', name: 'Capital', type: 'EQUITY' },
  { key: 'RETAINED_EARNINGS', code: '3605', name: 'Resultados acumulados', type: 'EQUITY' },
  { key: 'SALES_REVENUE', code: '4135', name: 'Ventas de mercancía', type: 'INCOME' },
  // El domicilio propio integra el precio de la operación: ingreso operacional.
  { key: 'DELIVERY_REVENUE', code: '41359501', name: 'Ingresos por domicilios', type: 'INCOME' },
  { key: 'SALES_RETURNS', code: '4175', name: 'Devoluciones en ventas', type: 'INCOME' },
  { key: 'OTHER_INCOME', code: '4295', name: 'Otros ingresos', type: 'INCOME' },
  { key: 'CASH_SURPLUS', code: '429553', name: 'Sobrantes de caja', type: 'INCOME' },
  { key: 'COGS', code: '6135', name: 'Costo de la mercancía vendida', type: 'COST' },
  { key: 'OPERATING_EXPENSES', code: '5195', name: 'Gastos operativos', type: 'EXPENSE' },
  { key: 'CARD_FEES', code: '5305', name: 'Comisiones financieras', type: 'EXPENSE' },
  { key: 'CASH_OVER_SHORT', code: '5315', name: 'Faltantes de caja', type: 'EXPENSE' },
  // Impuestos que el comercio asume sin trasladarlos al cliente; aún sin regla de contabilización.
  { key: 'ASSUMED_TAXES', code: '531520', name: 'Impuestos asumidos', type: 'EXPENSE' },
  { key: 'CASH_ROUNDING', code: '5395', name: 'Redondeo de efectivo', type: 'EXPENSE' }
]

/** Default concept → account (by default account key). */
export const DEFAULT_MAPPINGS: Readonly<Record<Concept, string>> = {
  COLLECTION_CASH: 'CASH',
  // Non-cash money is not in the bank until the provider settles it.
  COLLECTION_CARD: 'PENDING_SETTLEMENT',
  COLLECTION_BANK_TRANSFER: 'PENDING_SETTLEMENT',
  COLLECTION_DIGITAL_WALLET: 'PENDING_SETTLEMENT',
  COLLECTION_OTHER: 'PENDING_SETTLEMENT',
  CASH_SAFE: 'CASH_SAFE',
  CASH_IN_TRANSIT: 'CASH_IN_TRANSIT',
  SALES_REVENUE: 'SALES_REVENUE',
  SALES_RETURNS: 'SALES_RETURNS',
  DELIVERY_REVENUE: 'DELIVERY_REVENUE',
  TIPS_PAYABLE: 'TIPS_PAYABLE',
  THIRD_PARTY_PAYABLE: 'THIRD_PARTY_PAYABLE',
  UNCLASSIFIED_CHARGES: 'UNCLASSIFIED_CHARGES',
  TAX_PAYABLE_VAT: 'TAXES_PAYABLE',
  TAX_PAYABLE_INC: 'INC_PAYABLE',
  ACCOUNTS_PAYABLE: 'ACCOUNTS_PAYABLE',
  SUPPLIER_ADVANCES: 'SUPPLIER_ADVANCES',
  INVENTORY: 'INVENTORY',
  COST_OF_SALES: 'COGS',
  OPERATING_EXPENSES: 'OPERATING_EXPENSES',
  CASH_OVER_SHORT: 'CASH_OVER_SHORT',
  CASH_SURPLUS: 'CASH_SURPLUS',
  CASH_ROUNDING: 'CASH_ROUNDING'
}

/** Assets, costs and expenses grow on the debit side; the rest on the credit side. */
export function normalSide (type: AccountType): NormalSide {
  return type === 'ASSET' || type === 'COST' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT'
}

/** Payment kinds (sale_payments.paymentKind) → collection concept. */
export function collectionConcept (paymentKind: string): Concept {
  switch (paymentKind) {
    case 'CASH': return 'COLLECTION_CASH'
    case 'CARD': return 'COLLECTION_CARD'
    case 'BANK_TRANSFER': return 'COLLECTION_BANK_TRANSFER'
    case 'DIGITAL_WALLET': return 'COLLECTION_DIGITAL_WALLET'
    case 'OTHER': return 'COLLECTION_OTHER'
    default: throw new Error(`ACCOUNTING_UNKNOWN_PAYMENT_KIND: ${paymentKind}`)
  }
}
