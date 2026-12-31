import { models } from '@shared/infrastructure/db/sequelize/orm/models'
import fs from 'fs'

import { LicenseService, type LicensingPorts } from '../application/license.service'
import { parseLicensingMode } from '../domain/license'
import type { Jwks } from '../domain/permit'
import { createBillingClient } from '../infrastructure/billing-client'
import { SequelizeLicenseRepository } from '../infrastructure/db/sequelize/sequelize-license.repository'
import { type DeviceIdentity,loadOrCreateDeviceIdentity } from '../infrastructure/device-identity'
import { hasOpenOrders, hasOpenWork } from '../infrastructure/open-work.reader'

/** POS_BILLING_JWKS: inline JSON or a file path (pinned keys shipped with the installer). */
const readJwks = (value: string | undefined): Jwks | null => {
  if (!value) return null
  const text = value.trim().startsWith('{') ? value : fs.readFileSync(value, 'utf8')
  const parsed = JSON.parse(text) as Jwks

  if (!Array.isArray(parsed?.keys)) throw new Error('POS_BILLING_JWKS no es un JWKS válido')

  return parsed
}

/**
 * Without POS_BILLING_URL (development) the license never restricts. Env:
 * POS_BILLING_URL (…/api/v1/billing), POS_BILLING_ISSUER, POS_BILLING_JWKS,
 * POS_BILLING_ALLOW_REMOTE_JWKS=true (development only), POS_LICENSING_MODE=OFF|OBSERVE|ENFORCE.
 */
export const buildLicensingPorts = (env: NodeJS.ProcessEnv = process.env): LicensingPorts | null => {
  const mode = parseLicensingMode(env.POS_LICENSING_MODE)

  if (!env.POS_BILLING_URL || mode === 'OFF') return null
  // A bad licensing config must never take the whole backend (sales included) down at import: it is logged
  // and licensing stays disabled.
  let trustedJwks: Jwks | null

  try {
    trustedJwks = readJwks(env.POS_BILLING_JWKS)
  } catch (error) {
    console.error(`licensing disabled: POS_BILLING_JWKS no es válido (${error instanceof Error ? error.message : String(error)})`)

    return null
  }
  const allowRemoteJwks = env.POS_BILLING_ALLOW_REMOTE_JWKS === 'true' && env.NODE_ENV !== 'production'

  if (!trustedJwks && !allowRemoteJwks) {
    console.error('licensing disabled: POS_BILLING_JWKS es obligatorio cuando POS_BILLING_URL está configurado')

    return null
  }
  if (!env.POS_BILLING_ISSUER) {
    console.error('licensing disabled: POS_BILLING_ISSUER es obligatorio cuando POS_BILLING_URL está configurado')

    return null
  }
  const identities = new Map<string, DeviceIdentity>()

  return {
    billing: createBillingClient(env.POS_BILLING_URL),
    repo: new SequelizeLicenseRepository(),
    identityFor: idStore => {
      let identity = identities.get(idStore)

      if (!identity) {
        identity = loadOrCreateDeviceIdentity(idStore)
        identities.set(idStore, identity)
      }

      return identity
    },
    storeName: async idStore => {
      const store = await models.Store.schema('public').findOne({ attributes: ['storeName'], where: { idStore }, raw: true }) as { storeName?: string } | null

      return store?.storeName ?? ''
    },
    hasOpenWork,
    hasOpenOrders,
    config: { issuer: env.POS_BILLING_ISSUER, trustedJwks, allowRemoteJwks, mode }
  }
}

export const LicensingServices = {
  license: new LicenseService(buildLicensingPorts())
}
