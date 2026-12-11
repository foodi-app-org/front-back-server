import { QueryInterface } from 'sequelize'
import { v4 as uuidv4 } from 'uuid'

import { MODULES_MODEL } from '../../models/sequelize-modules.model'
import { SUB_MODULES_MODEL } from '../../models/sequelize-sub-modules.model'

/**
 * Unified migration: modules array contains submodules so migration can be executed in one pass.
 */
type SubmoduleSeed = { smName: string; view: string; smPath: string; smPriority: number; smIcon: string }
type ModuleSeed = {
  mName: string; view: string; mPath: string; mPriority: number; mIcon: string
  globalConfig: Record<string, unknown>; submodules: SubmoduleSeed[]
}

/**
 * Store navigation, grouped by what the merchant does. Rules:
 *  - `view` is the permission key (roles grant read per view), so related screens share it.
 *  - Every path is a real admin route; paths starting with `?` open a panel (Aside actions).
 *  - Priorities are integers (the column is INTEGER) and paths fit STRING(50).
 * The store profile is linked from the Aside header, so it has no entry here.
 */
export const STORE_MENU: ModuleSeed[] = [
  {
    mName: 'Inicio', view: 'dashboard', mPath: 'dashboard', mPriority: 1, mIcon: 'home',
    globalConfig: {}, submodules: []
  },
  {
    mName: 'Ventas', view: 'orders', mPath: 'orders', mPriority: 2, mIcon: 'IconTicket',
    globalConfig: { defaultView: 'table', autoRefreshMs: 15000, options: ['Table', 'Grid', 'Columns'] },
    submodules: [
      { smName: 'Pedidos', view: 'orders', smPath: 'orders', smPriority: 1, smIcon: 'IconTicket' },
      { smName: 'Conciliación de cobros', view: 'orders', smPath: 'orders/reconciliation', smPriority: 2, smIcon: 'IconSalesReconciliation' },
      { smName: 'Devoluciones', view: 'refunds', smPath: 'finance/refunds', smPriority: 3, smIcon: 'IconRefund' },
      { smName: 'Cancelaciones', view: 'refunds', smPath: 'finance/cancellations', smPriority: 4, smIcon: 'IconCancel' },
      { smName: 'Metas del día', view: 'orders', smPath: '?goals=true', smPriority: 5, smIcon: 'IconGoal' }
    ]
  },
  {
    mName: 'Caja y contabilidad', view: 'finance', mPath: 'finance', mPriority: 3, mIcon: 'IconCashRegister',
    globalConfig: {},
    submodules: [
      { smName: 'Cajas', view: 'finance', smPath: 'finance/cash', smPriority: 1, smIcon: 'IconCashRegister' },
      { smName: 'Contabilidad', view: 'finance', smPath: 'finance/accounting', smPriority: 2, smIcon: 'IconInvoice' }
    ]
  },
  {
    mName: 'Catálogo', view: 'products', mPath: 'products', mPriority: 4, mIcon: 'IconBox',
    globalConfig: {},
    submodules: [
      { smName: 'Productos', view: 'products', smPath: 'products/products?all=true', smPriority: 1, smIcon: 'IconBox' },
      { smName: 'Categorías', view: 'categories', smPath: 'categories', smPriority: 2, smIcon: 'IconCategorie' },
      { smName: 'Productos desactivados', view: 'products', smPath: 'products/disabled', smPriority: 3, smIcon: 'IconDelete' },
      { smName: 'Categorías desactivadas', view: 'categories', smPath: 'categories/disabled', smPriority: 4, smIcon: 'IconDelete' }
    ]
  },
  {
    mName: 'Inventario', view: 'inventory', mPath: 'inventory', mPriority: 5, mIcon: 'IconInventory',
    globalConfig: {},
    submodules: [
      { smName: 'Resumen', view: 'inventory', smPath: 'inventory', smPriority: 1, smIcon: 'IconInventory' },
      { smName: 'Unidades', view: 'inventory', smPath: 'inventory/units', smPriority: 2, smIcon: 'IconInventory' },
      { smName: 'Entradas', view: 'inventory', smPath: 'inventory/entries', smPriority: 3, smIcon: 'IconInventory' },
      { smName: 'Salidas', view: 'inventory', smPath: 'inventory/outputs', smPriority: 4, smIcon: 'IconInventory' },
      { smName: 'Historial', view: 'inventory', smPath: 'inventory/history', smPriority: 5, smIcon: 'IconHistory' }
    ]
  },
  {
    mName: 'Compras', view: 'purchases', mPath: 'purchases', mPriority: 6, mIcon: 'IconBox',
    globalConfig: {},
    submodules: [
      { smName: 'Proveedores', view: 'suppliers', smPath: 'suppliers', smPriority: 1, smIcon: 'IconUser' },
      { smName: 'Órdenes de compra', view: 'purchases', smPath: 'purchases/orders', smPriority: 2, smIcon: 'IconTicket' },
      { smName: 'Recepciones', view: 'purchases', smPath: 'purchases/receipts', smPriority: 3, smIcon: 'IconInventory' },
      { smName: 'Facturas de proveedor', view: 'purchases', smPath: 'purchases/invoices', smPriority: 4, smIcon: 'IconInvoice' },
      { smName: 'Cuentas por pagar', view: 'purchases', smPath: 'purchases/payables', smPriority: 5, smIcon: 'IconCashRegister' },
      { smName: 'Valoración del inventario', view: 'purchases', smPath: 'purchases/valuation', smPriority: 6, smIcon: 'IconChart' },
      { smName: 'Recetas', view: 'purchases', smPath: 'purchases/recipes', smPriority: 7, smIcon: 'IconBox' }
    ]
  },
  {
    mName: 'Clientes', view: 'clients', mPath: 'clients', mPriority: 7, mIcon: 'IconUser',
    globalConfig: {},
    submodules: [
      { smName: 'Activos', view: 'clients', smPath: 'clients/active', smPriority: 1, smIcon: 'IconUser' },
      { smName: 'Inactivos', view: 'clients', smPath: 'clients/inactive', smPriority: 2, smIcon: 'IconUser' }
    ]
  },
  {
    mName: 'Reportes', view: 'reports', mPath: 'analytics', mPriority: 8, mIcon: 'IconChart',
    globalConfig: {},
    submodules: [
      { smName: 'Ventas diarias', view: 'reports', smPath: 'sales/daily', smPriority: 1, smIcon: 'IconChart' },
      { smName: 'Ventas mensuales', view: 'reports', smPath: 'sales/monthly', smPriority: 2, smIcon: 'IconChart' },
      { smName: 'Analítica', view: 'reports', smPath: 'analytics/dashboard', smPriority: 3, smIcon: 'IconChart' },
      { smName: 'Exportar', view: 'reports', smPath: 'analytics/export', smPriority: 4, smIcon: 'IconUpTrend' }
    ]
  },
  {
    mName: 'Tienda', view: 'settings', mPath: 'configuration', mPriority: 9, mIcon: 'IconStore',
    globalConfig: {},
    submodules: [
      { smName: 'Configuración general', view: 'settings', smPath: 'configuration', smPriority: 1, smIcon: 'IconConfig' },
      { smName: 'Perfil del negocio', view: 'settings', smPath: 'configuration/business', smPriority: 2, smIcon: 'IconStore' },
      { smName: 'Horarios', view: 'schedules', smPath: 'schedules', smPriority: 3, smIcon: 'time' },
      { smName: 'Tiempo de entrega', view: 'schedules', smPath: '?time=true', smPriority: 4, smIcon: 'time' },
      { smName: 'Métodos de entrega', view: 'settings', smPath: 'configuration/delivery', smPriority: 5, smIcon: 'IconDelivery' },
      { smName: 'Notificaciones', view: 'settings', smPath: 'configuration/notifications', smPriority: 6, smIcon: 'IconNotification' },
      { smName: 'WhatsApp', view: 'whatsapp', smPath: 'whatsapp', smPriority: 7, smIcon: 'IconWhatsApp' }
    ]
  },
  {
    mName: 'Usuarios y roles', view: 'roles', mPath: 'management', mPriority: 10, mIcon: 'IconPlusUser',
    globalConfig: {}, submodules: []
  }
]

/**
 * Unified migration: modules array contains submodules so migration can be executed in one pass.
 */
export const up = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  const modulesWithNested = STORE_MENU

  // Assign IDs and stringify globalConfig for database storage
  const modulesWithIds = modulesWithNested.map(m => ({
    ...m,
    mId: uuidv4(),
    mState: 1,
    globalConfig: JSON.stringify(m.globalConfig || {}) // stringify here
  }))

  // Prepare for bulk insert
  const modulesToInsert = modulesWithIds.map(({ submodules, ...moduleFields }) => moduleFields)

  const submodulesToInsert = modulesWithIds.flatMap(m =>
    (m.submodules || []).map(sm => ({
      ...sm,
      smId: uuidv4(),
      smState: 1,
      mId: m.mId
    }))
  )

  // Insert modules then submodules (respect FK)
  await queryInterface.bulkInsert({ tableName: MODULES_MODEL, schema: schemaName }, modulesToInsert)
  await queryInterface.bulkInsert({ tableName: SUB_MODULES_MODEL, schema: schemaName }, submodulesToInsert)
}

export const down = async (queryInterface: QueryInterface, schemaName: string): Promise<void> => {
  await queryInterface.bulkDelete({ tableName: SUB_MODULES_MODEL, schema: schemaName }, {}, {})
  await queryInterface.bulkDelete({ tableName: MODULES_MODEL, schema: schemaName }, {}, {})
}
