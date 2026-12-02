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

export const DEFAULT_ACCOUNTS: readonly DefaultAccount[] = [
  { key: 'CASH', code: '1105', name: 'Caja general', type: 'ASSET' },
  { key: 'CASH_SAFE', code: '110510', name: 'Caja fuerte y tesorería', type: 'ASSET' },
  { key: 'CASH_IN_TRANSIT', code: '110595', name: 'Efectivo en traslado', type: 'ASSET' },
  { key: 'BANK', code: '1110', name: 'Bancos', type: 'ASSET' },
  { key: 'PENDING_SETTLEMENT', code: '1345', name: 'Fondos pendientes de liquidación', type: 'ASSET' },
  { key: 'ACCOUNTS_RECEIVABLE', code: '1305', name: 'Cuentas por cobrar a clientes', type: 'ASSET' },
  { key: 'SUPPLIER_ADVANCES', code: '1330', name: 'Anticipos y avances a proveedores', type: 'ASSET' },
  { key: 'INVENTORY', code: '1435', name: 'Inventario de mercancías', type: 'ASSET' },
  { key: 'ACCOUNTS_PAYABLE', code: '2205', name: 'Proveedores', type: 'LIABILITY' },
  { key: 'THIRD_PARTY_PAYABLE', code: '2335', name: 'Recaudos a favor de terceros', type: 'LIABILITY' },
  { key: 'TIPS_PAYABLE', code: '2380', name: 'Propinas por pagar', type: 'LIABILITY' },
  { key: 'TAXES_PAYABLE', code: '2408', name: 'IVA por pagar', type: 'LIABILITY' },
  // Cuenta del impuesto al consumo por defecto: PENDIENTE de validar con contador (configurable por tenant).
  { key: 'INC_PAYABLE', code: '2495', name: 'Impuesto al consumo por pagar', type: 'LIABILITY' },
  { key: 'CUSTOMER_ADVANCES', code: '2805', name: 'Anticipos de clientes', type: 'LIABILITY' },
  { key: 'UNCLASSIFIED_CHARGES', code: '2815', name: 'Cargos cobrados por clasificar', type: 'LIABILITY' },
  { key: 'CAPITAL', code: '3105', name: 'Capital', type: 'EQUITY' },
  { key: 'RETAINED_EARNINGS', code: '3605', name: 'Resultados acumulados', type: 'EQUITY' },
  { key: 'SALES_REVENUE', code: '4135', name: 'Ventas de mercancía', type: 'INCOME' },
  { key: 'SALES_RETURNS', code: '4175', name: 'Devoluciones en ventas', type: 'INCOME' },
  { key: 'DELIVERY_REVENUE', code: '4235', name: 'Ingresos por domicilios', type: 'INCOME' },
  { key: 'OTHER_INCOME', code: '4295', name: 'Otros ingresos', type: 'INCOME' },
  { key: 'COGS', code: '6135', name: 'Costo de la mercancía vendida', type: 'COST' },
  { key: 'OPERATING_EXPENSES', code: '5195', name: 'Gastos operativos', type: 'EXPENSE' },
  { key: 'CARD_FEES', code: '5305', name: 'Comisiones financieras', type: 'EXPENSE' },
  { key: 'CASH_OVER_SHORT', code: '5315', name: 'Faltantes y sobrantes de caja', type: 'EXPENSE' },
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
