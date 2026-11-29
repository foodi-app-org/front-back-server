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
