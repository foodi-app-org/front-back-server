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
  // Dinero de un cliente sin venta registrada todavía [VALIDAR CONTADOR: cuenta y uso].
  'CUSTOMER_ADVANCES',
  // Expenses.
  'OPERATING_EXPENSES',
  'CASH_OVER_SHORT',
  // C10: sobrantes de caja como ingreso no operacional (antes reducían el gasto de faltantes).
  'CASH_SURPLUS',
  'CASH_ROUNDING'
] as const

export const VALUATION_CONCEPTS = ['INVENTORY', 'COST_OF_SALES'] as const

/**
 * Compras y proveedores (roadmap 07 §47.1). Cuentas por defecto [VALIDAR CONTADOR]: IVA descontable en la
 * subcuenta 240810 (D-P2), recepciones por facturar 220510, retenciones practicadas 2365/2367/2368 (apagadas
 * por defecto, D-P4), subcuenta de bancos 111005 para pagos fuera de la caja, ingreso financiero 4210 (pronto pago,
 * D-P12), mermas 519530, sobrantes de inventario 429505 y apertura valorada 360510 (D-P13). Cada concepto
 * tiene cuenta propia: una cuenta registra un solo concepto (H1). Se siembran también en
 * comercios existentes, sin tocar sus cuentas ni sus mapeos (`seedOwnedMappings`).
 */
export const PURCHASE_CONCEPTS = [
  'TAX_RECEIVABLE_VAT',
  'GOODS_RECEIVED_NOT_INVOICED',
  'WITHHOLDING_INCOME_PAYABLE',
  'WITHHOLDING_VAT_PAYABLE',
  'WITHHOLDING_ICA_PAYABLE',
  'BANK_ACCOUNT',
  'FINANCIAL_INCOME',
  'INVENTORY_LOSSES',
  'INVENTORY_SURPLUS',
  'INVENTORY_OPENING',
  // Gastos por naturaleza (plan 07 fase 1): cada categoría del módulo de gastos apunta a su concepto y cada
  // comercio puede remapearlo. OPERATING_EXPENSES queda como «otros gastos operativos».
  'EXPENSE_PAYROLL',
  'EXPENSE_FEES',
  'EXPENSE_RENT',
  'EXPENSE_UTILITIES',
  'EXPENSE_MAINTENANCE',
  'EXPENSE_MARKETING',
  'EXPENSE_SUPPLIES',
  'EXPENSE_TRANSPORT',
  // Costo de lo que prepara el negocio (sin proveedor): pasa de gasto a inventario hasta que se vende.
  'PRODUCTION_TRANSFER'
] as const

/** Every posting rule addresses one of these concepts, never an account code. */
export const CONCEPTS = [...BASE_CONCEPTS, ...VALUATION_CONCEPTS, ...PURCHASE_CONCEPTS] as const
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
  // Una cuenta registra un solo concepto: los pagos por banco a proveedores tienen subcuenta propia.
  { key: 'BANK_PAYMENTS', code: '111005', name: 'Bancos - pagos a proveedores', type: 'ASSET' },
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
  { key: 'GOODS_RECEIVED_NOT_INVOICED', code: '220510', name: 'Recepciones de mercancía por facturar', type: 'LIABILITY' },
  { key: 'WITHHOLDING_INCOME_PAYABLE', code: '2365', name: 'Retención en la fuente por pagar', type: 'LIABILITY' },
  { key: 'WITHHOLDING_VAT_PAYABLE', code: '2367', name: 'Impuesto a las ventas retenido por pagar', type: 'LIABILITY' },
  { key: 'WITHHOLDING_ICA_PAYABLE', code: '2368', name: 'Impuesto de industria y comercio retenido por pagar', type: 'LIABILITY' },
  { key: 'TAXES_PAYABLE', code: '2408', name: 'IVA por pagar', type: 'LIABILITY' },
  // D-P2: subcuenta de 2408 con saldo débito; el auxiliar fiscal concilia 2408 (generado) sin cambios.
  { key: 'VAT_RECEIVABLE', code: '240810', name: 'IVA descontable en compras', type: 'LIABILITY' },
  // Cuenta del impuesto al consumo por defecto: PENDIENTE de validar con contador (configurable por tenant).
  { key: 'INC_PAYABLE', code: '2495', name: 'Impuesto al consumo por pagar', type: 'LIABILITY' },
  { key: 'CUSTOMER_ADVANCES', code: '2805', name: 'Anticipos de clientes', type: 'LIABILITY' },
  { key: 'UNCLASSIFIED_CHARGES', code: '2895', name: 'Cargos cobrados por clasificar', type: 'LIABILITY' },
  { key: 'CAPITAL', code: '3105', name: 'Capital', type: 'EQUITY' },
  { key: 'RETAINED_EARNINGS', code: '3605', name: 'Resultados acumulados', type: 'EQUITY' },
  { key: 'INVENTORY_OPENING', code: '360510', name: 'Apertura valorada de inventario', type: 'EQUITY' },
  { key: 'SALES_REVENUE', code: '4135', name: 'Ventas de mercancía', type: 'INCOME' },
  // El domicilio propio integra el precio de la operación: ingreso operacional.
  { key: 'DELIVERY_REVENUE', code: '41359501', name: 'Ingresos por domicilios', type: 'INCOME' },
  { key: 'SALES_RETURNS', code: '4175', name: 'Devoluciones en ventas', type: 'INCOME' },
  { key: 'FINANCIAL_INCOME', code: '4210', name: 'Ingresos financieros', type: 'INCOME' },
  { key: 'INVENTORY_SURPLUS', code: '429505', name: 'Sobrantes de inventario', type: 'INCOME' },
  { key: 'OTHER_INCOME', code: '4295', name: 'Otros ingresos', type: 'INCOME' },
  { key: 'CASH_SURPLUS', code: '429553', name: 'Sobrantes de caja', type: 'INCOME' },
  { key: 'COGS', code: '6135', name: 'Costo de la mercancía vendida', type: 'COST' },
  { key: 'OPERATING_EXPENSES', code: '5195', name: 'Gastos operativos', type: 'EXPENSE' },
  // Gastos por naturaleza [VALIDAR CONTADOR]: códigos de referencia al PUC, remapeables por comercio.
  { key: 'EXPENSE_PAYROLL', code: '5105', name: 'Gastos de personal', type: 'EXPENSE' },
  { key: 'EXPENSE_FEES', code: '5110', name: 'Honorarios', type: 'EXPENSE' },
  { key: 'EXPENSE_RENT', code: '5120', name: 'Arrendamientos', type: 'EXPENSE' },
  { key: 'EXPENSE_UTILITIES', code: '5135', name: 'Servicios (energía, agua, gas, internet)', type: 'EXPENSE' },
  { key: 'EXPENSE_MAINTENANCE', code: '5145', name: 'Mantenimiento y reparaciones', type: 'EXPENSE' },
  { key: 'EXPENSE_MARKETING', code: '523560', name: 'Publicidad y propaganda', type: 'EXPENSE' },
  { key: 'EXPENSE_SUPPLIES', code: '519525', name: 'Elementos de aseo y cafetería', type: 'EXPENSE' },
  { key: 'EXPENSE_TRANSPORT', code: '5155', name: 'Gastos de viaje y transporte', type: 'EXPENSE' },
  { key: 'INVENTORY_LOSSES', code: '519530', name: 'Pérdidas de inventario (mermas y vencidos)', type: 'EXPENSE' },
  // [VALIDAR CONTADOR]: contrapartida (crédito) del costo de los productos preparados que entran al inventario.
  { key: 'PRODUCTION_TRANSFER', code: '519540', name: 'Costo trasladado a productos preparados', type: 'EXPENSE' },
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
  CUSTOMER_ADVANCES: 'CUSTOMER_ADVANCES',
  INVENTORY: 'INVENTORY',
  COST_OF_SALES: 'COGS',
  OPERATING_EXPENSES: 'OPERATING_EXPENSES',
  CASH_OVER_SHORT: 'CASH_OVER_SHORT',
  CASH_SURPLUS: 'CASH_SURPLUS',
  CASH_ROUNDING: 'CASH_ROUNDING',
  TAX_RECEIVABLE_VAT: 'VAT_RECEIVABLE',
  GOODS_RECEIVED_NOT_INVOICED: 'GOODS_RECEIVED_NOT_INVOICED',
  WITHHOLDING_INCOME_PAYABLE: 'WITHHOLDING_INCOME_PAYABLE',
  WITHHOLDING_VAT_PAYABLE: 'WITHHOLDING_VAT_PAYABLE',
  WITHHOLDING_ICA_PAYABLE: 'WITHHOLDING_ICA_PAYABLE',
  BANK_ACCOUNT: 'BANK_PAYMENTS',
  FINANCIAL_INCOME: 'FINANCIAL_INCOME',
  INVENTORY_LOSSES: 'INVENTORY_LOSSES',
  INVENTORY_SURPLUS: 'INVENTORY_SURPLUS',
  INVENTORY_OPENING: 'INVENTORY_OPENING',
  EXPENSE_PAYROLL: 'EXPENSE_PAYROLL',
  EXPENSE_FEES: 'EXPENSE_FEES',
  EXPENSE_RENT: 'EXPENSE_RENT',
  EXPENSE_UTILITIES: 'EXPENSE_UTILITIES',
  EXPENSE_MAINTENANCE: 'EXPENSE_MAINTENANCE',
  EXPENSE_MARKETING: 'EXPENSE_MARKETING',
  EXPENSE_SUPPLIES: 'EXPENSE_SUPPLIES',
  EXPENSE_TRANSPORT: 'EXPENSE_TRANSPORT',
  PRODUCTION_TRANSFER: 'PRODUCTION_TRANSFER'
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
