import { StatusTypeOrder } from '@shared/constants/statusTypeOrder'

/**
 * Statuses the platform owns: the financial ones (money and accounting depend on them).
 * The internal ones seeded with every store (ESPERA, ACEPTADA, EN PROCESO, LISTOS) belong to
 * the store like any status it creates: it can rename or remove them.
 */
const SYSTEM_STATUS_NAMES = new Set<string>([
  StatusTypeOrder.PENDING,
  StatusTypeOrder.CONCLUDES,
  StatusTypeOrder.REJECTED
])

export const isSystemStatus = (name: string): boolean => SYSTEM_STATUS_NAMES.has(String(name).trim().toUpperCase())
