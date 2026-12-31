import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationScope } from '@modules/app_configurations/domain/entities/app-configuration.entity'
import { AppConfigurationServices } from '@modules/app_configurations/main/factories/app-configuration-services.factory'
import { defaultProfile } from '@modules/pos_print_manager/domain/types'
import { imageToMono, monoToPng } from '@modules/pos_print_manager/infrastructure/images'
import { StoreServicesPublic } from '@modules/store/main/factories/store-services.factory'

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

const MAX_LOGO_BYTES = 4 * 1024 * 1024
const LOGO_WIDTH_DOTS = 256

async function readUploadedLogo(fileName: string, idStore: string): Promise<Buffer | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(idStore) ||
      // `store_<id>.png` (older uploads) or `store_<id>-<timestamp>-<random>.png`.
      !(fileName.startsWith(`store_${idStore}.`) || fileName.startsWith(`store_${idStore}-`)) ||
      !/^[a-zA-Z0-9_-]+\.(png|jpe?g|gif|webp|svg)$/i.test(fileName)) return null

  // The logo uploader stores the filename relative to this application directory.
  const file = await open(join(homedir(), process.env.PATH_EXTERNAL_OS ?? '', fileName),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)

  try {
    const stat = await file.stat()

    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_LOGO_BYTES) return null
    const buffer = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)

    return bytesRead === buffer.length ? buffer : null
  } finally {
    await file.close()
  }
}

async function downloadLogo(url: string): Promise<Buffer | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3000)

  try {
    const response = await fetch(url, { signal: controller.signal })

    if (!response.ok || !response.headers.get('content-type')?.startsWith('image/') || !response.body) return null
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = response.body.getReader()

    try {
      for (;;) {
        const { done, value } = await reader.read()

        if (done) return Buffer.concat(chunks, size)
        size += value.length
        if (size > MAX_LOGO_BYTES) return null
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

/** Reads the current logo from the same store record used by the upload and delete flows. */
export const loadLogoBase64 = async (idStore: string): Promise<string | null> => {
  try {
    const store = await StoreServicesPublic.findById.execute(idStore)
    const logo = store?.Image?.trim()

    if (!logo) return null
    const source = /^https?:\/\//i.test(logo) ? await downloadLogo(logo) : await readUploadedLogo(logo, idStore)

    if (!source?.length) return null

    // Prepare a compact monochrome PNG before queuing the ticket, so a corrupt logo cannot abort a print job.
    const logoRaster = await imageToMono(source, 'IMG_DEFAULT', {
      ...defaultProfile, widthDots: LOGO_WIDTH_DOTS, dither: 'floyd-steinberg'
    })

    return monoToPng(logoRaster).toString('base64')
  } catch {
    return null
  }
}
