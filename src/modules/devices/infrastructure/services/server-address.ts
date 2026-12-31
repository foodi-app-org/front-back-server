import { networkInterfaces } from 'node:os'

/** IPv4 clients reach a dual-stack server as ::ffff:a.b.c.d. */
const plain = (ip: string): string => ip.trim().toLowerCase().replace(/^::ffff:/, '')
const isLoopback = (ip: string): boolean => ip === '::1' || ip.startsWith('127.')

/**
 * True when the address is the server's own computer: loopback or an address of one of its network
 * interfaces (read on each call: the LAN address changes with the network).
 */
export const isServerAddress = (ip: string | null | undefined): boolean => {
  if (typeof ip !== 'string' || ip.trim() === '') return false
  const address = plain(ip)

  if (isLoopback(address)) return true
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      if (plain(entry.address) === address) return true
    }
  }

  return false
}
