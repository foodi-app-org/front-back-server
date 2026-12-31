import os from 'node:os'

/** Virtual/tunnel interfaces that are never the Wi‑Fi/LAN address. */
const VIRTUAL_INTERFACE = /^(lo|docker|br-|veth|vmnet|vboxnet|utun|awdl|llw|bridge|tun|tap|zt|tailscale|wg)/i
/** Wi‑Fi / primary Ethernet names first (macOS en0, Linux wl*, Windows "Wi-Fi"). */
const PREFERRED_INTERFACE = /^(en0|wlan|wl|wi-?fi|wireless|eth0|en1|ethernet)/i

/**
 * IPv4 of the machine on the local network (the Wi‑Fi it is connected to).
 * Skips loopback, link-local (169.254.x) and virtual interfaces.
 */
export const getLocalIpv4 = (
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): string | null => {
  const candidates: Array<{ name: string, address: string }> = []

  for (const [name, configs] of Object.entries(interfaces)) {
    if (!configs || VIRTUAL_INTERFACE.test(name)) continue

    for (const config of configs) {
      if (config.family !== 'IPv4' || config.internal || config.address.startsWith('169.254.')) continue
      candidates.push({ name, address: config.address })
    }
  }

  const preferred = candidates.find(candidate => PREFERRED_INTERFACE.test(candidate.name))

  return (preferred ?? candidates[0])?.address ?? null
}

const PRIVATE_IPV4 = /^(10\.\d{1,3}|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/

export const isPrivateIpv4 = (ip: string): boolean => PRIVATE_IPV4.test(ip)

/**
 * Hostname that resolves to a LAN IP through wildcard DNS (nip.io):
 * 192.168.40.7 → 192-168-40-7.nip.io. Chat apps (WhatsApp) do not linkify
 * URLs whose host is a bare IP, but they do linkify real domain names.
 * Opt-in (INVITATION_LAN_DNS=nip.io): browsers auto-upgrade domain names to
 * https, which this http-only POS does not serve, so bare IPs are the default.
 * Only private IPs are mapped.
 */
export const lanHostname = (ip: string, suffix = process.env.INVITATION_LAN_DNS ?? 'off'): string => {
  const domain = suffix.trim().toLowerCase()

  if (!isPrivateIpv4(ip) || !domain || domain === 'off' || !/^[a-z0-9.-]+$/.test(domain)) return ip

  return `${ip.replace(/\./g, '-')}.${domain}`
}

const DEV_LAN_ORIGIN = /^http:\/\/((?:\d{1,3}\.){3}\d{1,3}|((?:\d{1,3}-){3}\d{1,3})\.nip\.io)(:\d{2,5})?$/

/**
 * Development only: pages served from this machine on the LAN (by IP or by
 * its nip.io name). Restricted to private ranges.
 */
export const isDevLanOrigin = (origin: string): boolean => {
  const match = DEV_LAN_ORIGIN.exec(origin)

  if (!match) return false
  const ip = match[2] ? match[2].replace(/-/g, '.') : match[1]

  return isPrivateIpv4(ip)
}

/**
 * Origin reported by the desktop LAN gateway (already authenticated by its key) for the page a
 * device opened: `http://<ip>:<port>`, or `https://<ip>:<port>` on the gateway's secure port
 * (phones need a secure context for the live camera). Used as the return origin of the central
 * sign-in. Anything that is not exactly an http(s) origin is rejected.
 */
export const trustedLanOrigin = (origin: string | null | undefined): string | null => {
  if (!origin) return null
  try {
    const parsed = new URL(origin)
    const web = parsed.protocol === 'http:' || parsed.protocol === 'https:'

    return web && parsed.origin === origin && !parsed.username && !parsed.password ? parsed.origin : null
  } catch {
    return null
  }
}
