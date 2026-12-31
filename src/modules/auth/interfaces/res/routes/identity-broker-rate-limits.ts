import {
 bodyDeviceId, clientIp, type RateRule
} from '../../../../../shared/infrastructure/security/rate-limiter'

const MINUTE = 60_000

export const createIdentityBrokerStartRules = (options: {
  development?: boolean
  deviceLimit?: number
  ipLimit?: number
} = {}): RateRule[] => {
  const development = options.development === true

  return [
    {
      name: 'identity-broker-start:device',
      limit: options.deviceLimit ?? (development ? 30 : 10),
      // Short block (2 min): Google sign-in is a retry-friendly flow.
      windowMs: 2 * MINUTE,
      key: bodyDeviceId
    },
    {
      name: 'identity-broker-start:ip',
      limit: options.ipLimit ?? 600,
      windowMs: 15 * MINUTE,
      key: clientIp
    }
  ]
}
