import { StatusTypeOrder } from '@shared/constants/statusTypeOrder'

const SYSTEM_STATUS_NAMES = new Set<string>(Object.values(StatusTypeOrder))

/** Statuses seeded with every store; the store can only rename or remove the ones it created. */
export const isSystemStatus = (name: string): boolean => SYSTEM_STATUS_NAMES.has(String(name).trim().toUpperCase())
