import type { PermissionMap } from '../../../shared/infrastructure/authorization/permission-catalog'

/** Stored like every role created from the app: upper case. */
export const CASHIER_ROLE = 'CAJERO'
export const CASHIER_DESCRIPTION = 'Vende y maneja su propia caja. No saca dinero, no devuelve, no corrige ventas y no ve costos ni contabilidad.'

/** Predefined cashier: sells, reads the catalog, registers clients and works their own shift. Withdrawals and expenses need `cash.update`. */
export const CASHIER_PERMISSIONS: Readonly<PermissionMap> = Object.freeze<PermissionMap>({
  orders: ['read', 'create'],
  cash: ['read', 'create'],
  products: ['read'],
  categories: ['read'],
  clients: ['read', 'create']
})
