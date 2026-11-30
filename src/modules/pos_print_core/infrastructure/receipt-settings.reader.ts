import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'

import {
  DEFAULT_RECEIPT_SETTINGS,
  normalizeReceiptSettings,
  RECEIPT_SETTINGS_COMPONENT,
  type ReceiptSettings
} from '../domain/receipt-settings'

/** Store receipt settings; printing never fails because of configuration. */
export const loadReceiptSettings = async (idStore: string): Promise<ReceiptSettings> => {
  if (!idStore) return DEFAULT_RECEIPT_SETTINGS
  try {
    const rows = await AppConfigurationServices.getAll.execute({
      scope: ConfigurationScope.STORE,
      ownerId: idStore,
      componentName: RECEIPT_SETTINGS_COMPONENT,
      limit: 200,
      offset: 0
    }) as unknown as Array<{ key: string, value: unknown }>
    return normalizeReceiptSettings(Array.isArray(rows) ? rows : [])
  } catch (error) {
    console.warn('[pos_print_core] receipt settings unavailable, using defaults:', error instanceof Error ? error.message : error)
    return DEFAULT_RECEIPT_SETTINGS
  }
}

const MAX_LOGO_BYTES = 512 * 1024

/**
 * Downloads the store logo as base64 for the printer (http/https only, small
 * images, short timeout). Any failure prints the ticket without logo.
 */
export const loadLogoBase64 = async (url: unknown, timeoutMs = 3000): Promise<string | null> => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal })
    const type = response.headers.get('content-type') ?? ''
    if (!response.ok || !type.startsWith('image/')) return null
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length === 0 || buffer.length > MAX_LOGO_BYTES) return null
    return buffer.toString('base64')
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
