import { TAX_CATALOG } from '@modules/taxes/domain/tax-catalog'
import {
  hasPermission,
  type PermissionAction,
  type PermissionMap
} from '@shared/infrastructure/authorization/permission-catalog'

import {
  ReportCatalogCategory,
  ReportCategory,
  ReportDefinition
} from '../types'

/**
 * Human readable labels for each report category.
 */
export const CATEGORY_LABELS: Record<ReportCategory, string> = {
  SALES: 'Ventas',
  PRODUCTS: 'Productos',
  INVENTORY: 'Inventario y stock',
  PURCHASES: 'Compras y proveedores',
  EXPENSES: 'Salidas y gastos',
  CASH: 'Caja y métodos de pago',
  BILLING: 'Facturación',
  CLIENTS: 'Clientes',
  EMPLOYEES: 'Empleados y operación',
  FINANCIAL: 'Financieros y consolidados'
}

const BOTH_FORMATS: ('XLSX' | 'CSV')[] = ['XLSX', 'CSV']
/**
 * Reason used for reports whose underlying models do not yet exist in the POS.
 */
const PENDING_NO_MODEL =
  'Pendiente: el POS aún no cuenta con los modelos/entidades requeridos para este reporte.'

/**
 * The authoritative report catalog. The backend owns this definition so new
 * reports can be added here without touching the frontend. Reports flagged as
 * `enabled: false` are surfaced to the UI as unavailable (with a reason) rather
 * than hidden, matching the requirement to never present fictitious data.
 *
 * Implemented reports map to a data service in
 * {@link file://../../infrastructure/data/report-data.registry.ts}.
 */
export const REPORT_DEFINITIONS: ReportDefinition[] = [
  // ----------------------------------------------------------------- SALES
  {
    id: 'sales.summary',
    name: 'Resumen general de ventas',
    description:
      'Totales de ventas confirmadas del periodo: número de ventas, ingreso total, ticket promedio, descuentos y propinas.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'metric', label: 'Métrica', type: 'string' },
      { key: 'value', label: 'Valor', type: 'string' }
    ]
  },
  {
    id: 'sales.detail',
    name: 'Detalle de ventas',
    description:
      'Una fila por venta confirmada con su código, fecha, total, descuento, propina, método de pago y canal.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [
      {
        key: 'paymentMethod',
        label: 'Método de pago',
        type: 'PAYMENT_METHOD',
        multiple: true
      }
    ],
    availableFields: [
      { key: 'kind', label: 'Tipo', type: 'string' },
      { key: 'code', label: 'Código', type: 'string' },
      { key: 'date', label: 'Fecha', type: 'datetime' },
      { key: 'total', label: 'Total', type: 'currency' },
      { key: 'discount', label: 'Descuento', type: 'currency' },
      { key: 'tip', label: 'Propina', type: 'currency' },
      { key: 'paymentMethod', label: 'Método de pago', type: 'string' },
      { key: 'channel', label: 'Canal', type: 'string' }
    ]
  },
  {
    id: 'sales.byDay',
    name: 'Ventas por día',
    description: 'Total neto por día: ventas confirmadas menos devoluciones, según el día en que se confirmaron.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'day', label: 'Día', type: 'date' },
      { key: 'orders', label: 'Ventas', type: 'number' },
      { key: 'refunds', label: 'Devoluciones', type: 'currency' },
      { key: 'total', label: 'Total neto', type: 'currency' }
    ]
  },
  {
    id: 'sales.byPaymentMethod',
    name: 'Ventas por método de pago',
    description: 'Cuánto se cobró y cuánto se devolvió en cada medio de pago de las ventas cerradas, con el redondeo de efectivo aparte. Un pago mixto suma en cada medio.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'paymentMethod', label: 'Método de pago', type: 'string' },
      { key: 'orders', label: 'Ventas', type: 'number' },
      { key: 'collected', label: 'Cobrado', type: 'currency' },
      { key: 'refunds', label: 'Devuelto', type: 'currency' },
      { key: 'total', label: 'Total neto', type: 'currency' },
      { key: 'cashRounding', label: 'Redondeo efectivo', type: 'currency' }
    ]
  },
  {
    id: 'sales.byProduct',
    name: 'Ventas por producto',
    description:
      'Unidades vendidas e ingreso de cada producto en el periodo.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'product', label: 'Producto', type: 'string' },
      { key: 'parent', label: 'Producto principal', type: 'string' },
      { key: 'units', label: 'Unidades', type: 'number' },
      { key: 'total', label: 'Ingreso', type: 'currency' }
    ]
  },
  {
    id: 'sales.topProducts',
    name: 'Productos más vendidos',
    description: 'Ranking de productos y complementos por unidades vendidas en el periodo.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'product', label: 'Producto', type: 'string' },
      { key: 'parent', label: 'Producto principal', type: 'string' },
      { key: 'units', label: 'Unidades', type: 'number' },
      { key: 'total', label: 'Ingreso', type: 'currency' }
    ]
  },
  {
    id: 'sales.cancelled',
    name: 'Ventas canceladas / pedidos no confirmados',
    description:
      'Pedidos del periodo que no llegaron a confirmarse (cancelados o sin cerrar) y ventas cobradas que se cancelaron con devolución.',
    category: 'SALES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'code', label: 'Código', type: 'string' },
      { key: 'date', label: 'Fecha', type: 'datetime' },
      { key: 'status', label: 'Estado', type: 'string' },
      { key: 'total', label: 'Total', type: 'currency' }
    ]
  },

  // -------------------------------------------------------------- PRODUCTS
  {
    id: 'products.catalog',
    name: 'Catálogo completo de productos',
    description:
      'Listado de productos y complementos con precio, IVA, estado, stock actual y si gestionan inventario.',
    category: 'PRODUCTS',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'code', label: 'Código', type: 'string' },
      { key: 'name', label: 'Nombre', type: 'string' },
      { key: 'price', label: 'Precio', type: 'currency' },
      { key: 'vat', label: 'IVA %', type: 'number' },
      { key: 'stock', label: 'Stock', type: 'number' },
      { key: 'manageStock', label: 'Gestiona stock', type: 'boolean' },
      { key: 'status', label: 'Estado de stock', type: 'string' },
      { key: 'active', label: 'Activo', type: 'boolean' }
    ]
  },
  {
    id: 'products.lowStock',
    name: 'Productos con stock bajo / agotados',
    description:
      'Productos y complementos con inventario igual o por debajo de su mínimo o del umbral de stock bajo del comercio.',
    category: 'PRODUCTS',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'code', label: 'Código', type: 'string' },
      { key: 'name', label: 'Nombre', type: 'string' },
      { key: 'stock', label: 'Stock', type: 'number' },
      { key: 'minimum', label: 'Mínimo aplicado', type: 'number' },
      { key: 'status', label: 'Estado', type: 'string' }
    ]
  },

  // ------------------------------------------------------------- INVENTORY
  {
    id: 'inventory.current',
    name: 'Existencias actuales',
    description:
      'Existencias actuales de cada producto y complemento que controla inventario, con un valor estimado al precio de venta (no al costo).',
    category: 'INVENTORY',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'code', label: 'Código', type: 'string' },
      { key: 'name', label: 'Nombre', type: 'string' },
      { key: 'stock', label: 'Stock', type: 'number' },
      { key: 'status', label: 'Estado', type: 'string' },
      { key: 'price', label: 'Precio', type: 'currency' },
      { key: 'value', label: 'Valor estimado', type: 'currency' }
    ]
  },
  {
    id: 'inventory.movements',
    name: 'Historial de movimientos de inventario',
    description:
      'Entradas, salidas y ajustes de inventario registrados en el periodo.',
    category: 'INVENTORY',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [
      {
        key: 'movementType',
        label: 'Tipo de movimiento',
        type: 'MOVEMENT_TYPE',
        multiple: true,
        options: [
          { value: 'RESTOCK', label: 'Entrada' },
          { value: 'DECREMENT', label: 'Salida por venta' },
          { value: 'ADJUST', label: 'Ajuste' },
          { value: 'RESERVE', label: 'Reserva' },
          { value: 'RELEASE', label: 'Liberación' }
        ]
      }
    ],
    availableFields: [
      { key: 'date', label: 'Fecha', type: 'datetime' },
      { key: 'product', label: 'Producto', type: 'string' },
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'delta', label: 'Cantidad', type: 'number' },
      { key: 'unitCost', label: 'Costo unitario', type: 'currency' },
      { key: 'value', label: 'Valor', type: 'currency' },
      { key: 'reference', label: 'Referencia', type: 'string' }
    ]
  },
  {
    id: 'inventory.byOrigin',
    name: 'Existencias por origen',
    description:
      'De dónde vinieron las unidades: preparadas, compradas a cada proveedor o sin origen registrado. Entradas y salidas del periodo; lo que queda es de hoy.',
    category: 'INVENTORY',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'origin', label: 'Origen', type: 'string' },
      { key: 'supplier', label: 'Proveedor', type: 'string' },
      { key: 'entered', label: 'Entraron', type: 'number' },
      { key: 'sold', label: 'Vendidas o usadas en platos', type: 'number' },
      { key: 'otherOut', label: 'Otras salidas', type: 'number' },
      { key: 'onHand', label: 'Quedan hoy', type: 'number' },
      { key: 'blocked', label: 'Apartadas', type: 'number' },
      { key: 'soldCost', label: 'Costo de entrada de lo vendido', type: 'currency' },
      { key: 'soldWithoutCost', label: 'Vendidas sin costo', type: 'number' }
    ]
  },

  // -------------------------------------------------------------- CLIENTS
  {
    id: 'clients.list',
    name: 'Clientes registrados',
    description:
      'Clientes del establecimiento registrados dentro del periodo, con sus datos de contacto.',
    category: 'CLIENTS',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'name', label: 'Nombre', type: 'string' },
      { key: 'document', label: 'Documento', type: 'string' },
      { key: 'phone', label: 'Teléfono', type: 'string' },
      { key: 'email', label: 'Correo', type: 'string' },
      { key: 'createdAt', label: 'Registro', type: 'datetime' }
    ]
  },

  // -------------------------------------------------- PENDING (no models)
  // Roadmap 07 F14: reportes de compras desde facturas, notas crédito y recepciones de proveedor.
  {
    id: 'purchases.list',
    name: 'Compras realizadas',
    description: 'Facturas de proveedores del periodo (por fecha contable), con su IVA descontable y lo que queda por pagar.',
    category: 'PURCHASES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [{ key: 'thirdPartyId', label: 'Proveedor', type: 'PROVIDER', multiple: true }],
    availableFields: [
      { key: 'date', label: 'Fecha contable', type: 'date' },
      { key: 'number', label: 'Consecutivo', type: 'number' },
      { key: 'supplier', label: 'Proveedor', type: 'string' },
      { key: 'document', label: 'Documento', type: 'string' },
      { key: 'status', label: 'Estado', type: 'string' },
      { key: 'dueDate', label: 'Vence', type: 'date' },
      { key: 'subtotal', label: 'Subtotal', type: 'currency' },
      { key: 'tax', label: 'Impuestos', type: 'currency' },
      { key: 'deductible', label: 'IVA descontable', type: 'currency' },
      { key: 'total', label: 'Total', type: 'currency' },
      { key: 'balance', label: 'Saldo', type: 'currency' }
    ]
  },
  {
    id: 'purchases.payablesAging',
    name: 'Cuentas por pagar por antigüedad',
    description: 'Lo que se debe a cada proveedor al cierre del periodo, por días de vencimiento. Se compara con la contabilidad (cuentas 2205 y 1330).',
    category: 'PURCHASES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [{ key: 'thirdPartyId', label: 'Proveedor', type: 'PROVIDER', multiple: true }],
    availableFields: [
      { key: 'supplier', label: 'Proveedor', type: 'string' },
      { key: 'current', label: 'Por vencer', type: 'currency' },
      { key: 'days1to30', label: '1-30 días', type: 'currency' },
      { key: 'days31to60', label: '31-60 días', type: 'currency' },
      { key: 'days61to90', label: '61-90 días', type: 'currency' },
      { key: 'over90', label: 'Más de 90', type: 'currency' },
      { key: 'openInvoices', label: 'Total facturas', type: 'currency' },
      { key: 'advances', label: 'Anticipos', type: 'currency' },
      { key: 'reconciled', label: 'Conciliado con libro', type: 'string' }
    ]
  },
  {
    id: 'purchases.vatDeductible',
    name: 'IVA descontable en compras y gastos',
    description: 'Base e IVA de las compras y los gastos por tarifa: cuánto es descontable y cuánto no, menos lo revertido por notas crédito y anulaciones. Pendiente de validación del contador.',
    category: 'PURCHASES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [{ key: 'thirdPartyId', label: 'Proveedor', type: 'PROVIDER', multiple: true }],
    availableFields: [
      { key: 'taxCode', label: 'Tarifa', type: 'string' },
      { key: 'reason', label: 'Motivo', type: 'string' },
      { key: 'base', label: 'Base', type: 'currency' },
      { key: 'tax', label: 'Impuesto', type: 'currency' },
      { key: 'deductible', label: 'Descontable', type: 'currency' },
      { key: 'nonRecoverable', label: 'Mayor valor del costo', type: 'currency' }
    ]
  },
  {
    id: 'purchases.notInvoiced',
    name: 'Recepciones sin factura',
    description: 'Mercancía recibida que todavía no tiene factura ni fue devuelta, a la fecha de hoy (cuenta 220510).',
    category: 'PURCHASES',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [{ key: 'thirdPartyId', label: 'Proveedor', type: 'PROVIDER', multiple: true }],
    availableFields: [
      { key: 'date', label: 'Fecha recepción', type: 'date' },
      { key: 'receipt', label: 'Recepción', type: 'number' },
      { key: 'supplier', label: 'Proveedor', type: 'string' },
      { key: 'product', label: 'Producto', type: 'string' },
      { key: 'qty', label: 'Pendiente', type: 'number' },
      { key: 'unitCost', label: 'Costo unitario', type: 'currency' },
      { key: 'value', label: 'Valor', type: 'currency' }
    ]
  },
  {
    id: 'cash.summary',
    name: 'Resumen de caja',
    description: 'Aperturas, cierres, arqueos y diferencias de caja.',
    category: 'CASH',
    enabled: false,
    disabledReason: PENDING_NO_MODEL,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: []
  },
  {
    id: 'expenses.list',
    name: 'Gastos registrados',
    description: 'Gastos y egresos registrados en el periodo.',
    category: 'EXPENSES',
    enabled: false,
    disabledReason: PENDING_NO_MODEL,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: []
  },
  {
    id: 'billing.invoices',
    name: 'Facturas emitidas',
    description: 'Facturas electrónicas emitidas y su estado ante la DIAN (CUFE).',
    category: 'BILLING',
    enabled: false,
    disabledReason: PENDING_NO_MODEL,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: []
  },
  {
    // TAX-2.7: misma fuente que la query GraphQL taxReport (sale_tax_lines, ventas concluidas).
    id: 'financial.taxes',
    name: 'Impuestos por tarifa',
    description:
      'Base e impuesto (IVA, INC y bolsas) por tarifa de las ventas cerradas del periodo, menos las devoluciones confirmadas. Usa el impuesto guardado al momento de cada venta.',
    category: 'FINANCIAL',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'label', label: 'Tarifa', type: 'string' },
      { key: 'family', label: 'Tributo', type: 'string' },
      { key: 'rate', label: 'Tasa', type: 'number' },
      { key: 'salesBase', label: 'Base ventas', type: 'currency' },
      { key: 'salesTax', label: 'Impuesto ventas', type: 'currency' },
      { key: 'refundBase', label: 'Base devoluciones', type: 'currency' },
      { key: 'refundTax', label: 'Impuesto devoluciones', type: 'currency' },
      { key: 'netBase', label: 'Base neta', type: 'currency' },
      { key: 'netTax', label: 'Impuesto neto', type: 'currency' },
      { key: 'saleCount', label: 'Ventas', type: 'number' }
    ]
  },
  {
    // R3.08 (RPT-10): drill-down tarifa → venta → asiento.
    id: 'financial.taxesDetail',
    name: 'Impuestos por tarifa — detalle por venta',
    description:
      'Cada venta y devolución que suma en «Impuestos por tarifa», con su base, su impuesto y el número de asiento contable.',
    category: 'FINANCIAL',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [
      {
        key: 'taxCode',
        label: 'Tarifa',
        type: 'TAX_CODE',
        multiple: true,
        options: Object.values(TAX_CATALOG).map((tax) => ({ value: tax.code, label: tax.label }))
      }
    ],
    availableFields: [
      { key: 'kind', label: 'Tipo', type: 'string' },
      { key: 'date', label: 'Fecha', type: 'datetime' },
      { key: 'code', label: 'Venta', type: 'string' },
      { key: 'label', label: 'Tarifa', type: 'string' },
      { key: 'rate', label: 'Tasa', type: 'number' },
      { key: 'base', label: 'Base', type: 'currency' },
      { key: 'tax', label: 'Impuesto', type: 'currency' },
      { key: 'entries', label: 'Asientos', type: 'string' },
      { key: 'saleId', label: 'Id de venta', type: 'string' }
    ]
  },
  {
    // R3.04 (ACC-4): estado de resultados desde el libro diario.
    id: 'financial.profit',
    name: 'Estado de resultados (P&G)',
    description:
      'Ingresos, devoluciones, costo de ventas, gastos y utilidad del periodo según la contabilidad. Impuestos y propinas no son ingreso; sin costos registrados no se calcula el margen.',
    category: 'FINANCIAL',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'line', label: 'Concepto', type: 'string' },
      { key: 'amount', label: 'Valor', type: 'currency' }
    ]
  },
  {
    // Roadmap 07 F12: margen por producto con el costo congelado de cada venta (sale_cost_lines).
    id: 'financial.productMargin',
    name: 'Margen por producto',
    description: 'Ingreso neto, costo y margen bruto de cada producto y complemento. El costo es el promedio ponderado que quedó fijo al momento de cada venta; si el inventario inicial no tiene costo, queda pendiente.',
    category: 'FINANCIAL',
    enabled: true,
    supportedFormats: BOTH_FORMATS,
    supportsMultipleSelection: true,
    filters: [],
    availableFields: [
      { key: 'type', label: 'Tipo', type: 'string' },
      { key: 'product', label: 'Producto', type: 'string' },
      { key: 'units', label: 'Unidades', type: 'number' },
      { key: 'revenue', label: 'Ingreso', type: 'currency' },
      { key: 'cost', label: 'Costo', type: 'currency' },
      { key: 'margin', label: 'Margen', type: 'currency' },
      { key: 'marginPct', label: 'Margen %', type: 'string' },
      { key: 'costStatus', label: 'Estado del costo', type: 'string' }
    ]
  }
]

/**
 * Looks up a report definition by id.
 *
 * @param id - Report id.
 * @returns The definition or undefined when unknown.
 */
export const findReportDefinition = (id: string): ReportDefinition | undefined =>
  REPORT_DEFINITIONS.find((def) => def.id === id)

/**
 * Groups the catalog by category for grouped UI rendering. Empty categories are
 * omitted so the UI only shows groups that contain at least one report.
 *
 * @returns Ordered list of categories, each with its reports.
 */
export const getCatalogGroupedByCategory = (): ReportCatalogCategory[] => {
  const order: ReportCategory[] = [
    'SALES',
    'PRODUCTS',
    'INVENTORY',
    'PURCHASES',
    'EXPENSES',
    'CASH',
    'BILLING',
    'CLIENTS',
    'EMPLOYEES',
    'FINANCIAL'
  ]

  return order
    .map((category) => ({
      category,
      label: CATEGORY_LABELS[category],
      reports: REPORT_DEFINITIONS.filter((def) => def.category === category)
    }))
    .filter((group) => group.reports.length > 0)
}

/** Par (vista, acción) del catálogo de permisos, igual que los `Grant` de operation-policies. */
export type ReportGrant = readonly [view: string, action: PermissionAction]

const FINANCE_READ: ReportGrant = ['finance', 'read']
const ORDERS_READ: ReportGrant = ['orders', 'read']
/**
 * Permiso de datos que exige cada informe, además de `reports.export`/`reports.read`.
 * Basta uno de la lista (misma semántica `anyOf` que operation-policies) y replica la
 * política de la query equivalente: ventas → getAllSalesStore; productos → catálogo;
 * inventario → productStockMovements; clientes → getAllClients; anulaciones →
 * getSaleCancellation; caja, compras, gastos, facturación y financieros → `finance.read`
 * (profitAndLoss, taxReport, cash_management).
 */
const REPORT_CATEGORY_GRANTS: Record<ReportCategory, readonly ReportGrant[]> = {
  SALES: [ORDERS_READ],
  PRODUCTS: [['products', 'read'], ['orders', 'create'], ['inventory', 'read']],
  INVENTORY: [['inventory', 'read'], ['products', 'read']],
  PURCHASES: [FINANCE_READ],
  EXPENSES: [FINANCE_READ],
  CASH: [FINANCE_READ],
  BILLING: [FINANCE_READ],
  CLIENTS: [['clients', 'read'], ['orders', 'create']],
  EMPLOYEES: [['employees', 'read']],
  FINANCIAL: [FINANCE_READ]
}
/** Excepciones por informe al permiso de su categoría. */
const REPORT_GRANT_OVERRIDES: Readonly<Record<string, readonly ReportGrant[]>> = {
  'sales.cancelled': [['refunds', 'read'], ORDERS_READ],
  'products.lowStock': [['inventory', 'read']],
  // Lleva proveedor y costo de entrada.
  'inventory.byOrigin': [FINANCE_READ]
}

/**
 * Permisos aceptados para un informe; un id desconocido no tiene permisos (deny by default).
 *
 * @param reportId - Id del informe.
 * @returns Lista `anyOf` de permisos, vacía si el informe no existe.
 */
export const reportGrants = (reportId: string): readonly ReportGrant[] => {
  const def = findReportDefinition(reportId)

  if (!def) return []

  return REPORT_GRANT_OVERRIDES[reportId] ?? REPORT_CATEGORY_GRANTS[def.category]
}

/**
 * Indica si los permisos del actor alcanzan para generar/descargar el informe.
 *
 * @param permissions - Mapa de permisos efectivos del miembro (null = sin membresía).
 * @param reportId - Id del informe.
 */
export const canAccessReport = (permissions: PermissionMap | null | undefined, reportId: string): boolean =>
  !!permissions && reportGrants(reportId).some(([view, action]) => hasPermission(permissions, view, action))
