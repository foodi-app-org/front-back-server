/**
 * Permission catalog — single source of truth for RBAC.
 *
 * A permission is the pair (view, action). `view` matches the `view`
 * column of modules/sub_modules (the side menu), so the same key drives
 * navigation, GraphQL authorization and frontend guards.
 */

export const PERMISSION_ACTIONS = [
  'read',
  'create',
  'update',
  'delete',
  'approve',
  'cancel',
  'export',
  // Visibility scope: without it an employee only sees what they handle (OWN).
  'read_all'
] as const

export type PermissionAction = typeof PERMISSION_ACTIONS[number]

export const ACTION_LABELS: Record<PermissionAction, string> = {
  read: 'Consultar',
  create: 'Crear',
  update: 'Editar',
  delete: 'Eliminar',
  approve: 'Aprobar',
  cancel: 'Anular',
  export: 'Exportar',
  read_all: 'Ver lo de otros empleados'
}

export interface PermissionViewDefinition {
  view: string
  label: string
  actions: readonly PermissionAction[]
}

const CRUD: readonly PermissionAction[] = ['read', 'create', 'update', 'delete']

export const PERMISSION_VIEWS: readonly PermissionViewDefinition[] = Object.freeze([
  { view: 'dashboard', label: 'Inicio', actions: ['read', 'update'] },
  // read_all: ver y tomar pendientes de otros empleados (sin él: solo los propios o tomados).
  // approve (D-12): cortesías y descuentos por encima de StoreSettings.maxDiscountPercent.
  { view: 'orders', label: 'Ventas', actions: ['read', 'create', 'update', 'delete', 'cancel', 'approve', 'read_all'] },
  // read: ver salón · create: abrir cuenta · update: pedidos, comensales, pedir cuenta, trasladar
  // cancel: cancelar cuenta vacía · approve: cancelar una cuenta con consumos
  // read_all: ver y operar cuentas que atiende otro empleado (sin él: solo las asignadas a uno).
  { view: 'tables', label: 'Mesas y salón', actions: ['read', 'create', 'update', 'cancel', 'approve', 'read_all'] },
  { view: 'refunds', label: 'Devoluciones y anulaciones', actions: ['read', 'create', 'approve', 'cancel'] },
  // Turno de caja propio. read: consultar sus turnos · create: abrir, ingresar dinero, contar y cerrar ·
  // update: sacar dinero del cajón (retiros, gastos, pagos a proveedor, propinas). Nunca contabilidad ni turnos ajenos.
  { view: 'cash', label: 'Turno de caja propio', actions: ['read', 'create', 'update'] },
  { view: 'finance', label: 'Caja y contabilidad', actions: ['read', 'create', 'update', 'approve', 'export'] },
  { view: 'products', label: 'Productos', actions: CRUD },
  { view: 'categories', label: 'Categorías', actions: CRUD },
  // approve: adjust stock below what is committed to open table tabs (audited).
  { view: 'inventory', label: 'Inventario', actions: ['read', 'create', 'update', 'approve'] },
  { view: 'clients', label: 'Clientes', actions: CRUD },
  // Maestro de terceros (proveedores); delete = archivar (nunca se borra un tercero con documentos).
  { view: 'suppliers', label: 'Proveedores', actions: CRUD },
  // Compras: órdenes, recepciones, facturas de proveedor, devoluciones. approve: aprobar OC y anular documentos.
  { view: 'purchases', label: 'Compras', actions: ['read', 'create', 'update', 'approve', 'cancel'] },
  { view: 'reports', label: 'Reportes', actions: ['read', 'export'] },
  { view: 'settings', label: 'Configuración de la tienda', actions: ['read', 'update'] },
  { view: 'schedules', label: 'Horarios', actions: ['read', 'update'] },
  { view: 'whatsapp', label: 'WhatsApp del comercio', actions: ['read', 'update'] },
  { view: 'roles', label: 'Roles', actions: CRUD },
  { view: 'employees', label: 'Empleados', actions: CRUD }
])

const VIEW_INDEX = new Map(PERMISSION_VIEWS.map(definition => [definition.view, definition]))

export const isKnownView = (view: string): boolean => VIEW_INDEX.has(view)

export const isActionAllowedForView = (view: string, action: string): boolean => VIEW_INDEX.get(view)?.actions.includes(action as PermissionAction) ?? false

export type PermissionMap = Record<string, PermissionAction[]>

/** Every action of every view: effective permissions of the store owner. */
export const fullPermissions = (): PermissionMap => Object.fromEntries(
    PERMISSION_VIEWS.map(({ view, actions }) => [view, [...actions]])
  )

/**
 * Normalizes a stored permission JSON into the catalog.
 * Unknown views/actions are dropped (deny by default) and the result
 * is always a fresh object, safe from prototype pollution.
 */
export const normalizePermissionMap = (raw: unknown): PermissionMap => {
  let source: unknown = raw

  if (typeof source === 'string') {
    try { source = JSON.parse(source) } catch { return {} }
  }

  if (!source || typeof source !== 'object' || Array.isArray(source)) return {}

  const result: PermissionMap = {}

  for (const [rawView, rawActions] of Object.entries(source as Record<string, unknown>)) {
    const view = rawView.trim().toLowerCase()
    const definition = VIEW_INDEX.get(view)

    if (!definition || !Array.isArray(rawActions)) continue

    const actions = definition.actions.filter(action =>
      rawActions.some(item => typeof item === 'string' && item.trim().toLowerCase() === action)
    )

    if (actions.length > 0) result[view] = actions
  }

  return result
}

export const hasPermission = (
  permissions: PermissionMap,
  view: string,
  action: PermissionAction
): boolean => Object.prototype.hasOwnProperty.call(permissions, view) &&
    permissions[view].includes(action)
