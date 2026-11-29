/** @jest-environment node */
import type os from 'node:os'

import { getLocalIpv4 } from './network.utils'

const ipv4 = (address: string, internal = false): os.NetworkInterfaceInfo => ({
  address, family: 'IPv4', internal, netmask: '255.255.255.0', mac: '00:00:00:00:00:00', cidr: null
} as os.NetworkInterfaceInfo)

describe('getLocalIpv4', () => {
  it('prefiere la interfaz Wi‑Fi y descarta virtuales, loopback y link-local', () => {
    expect(getLocalIpv4({
      lo0: [ipv4('127.0.0.1', true)],
      docker0: [ipv4('172.17.0.1')],
      utun3: [ipv4('10.8.0.2')],
      en5: [ipv4('169.254.10.2')],
      en0: [ipv4('192.168.1.34')]
    })).toBe('192.168.1.34')
  })

  it('usa la primera IPv4 real si no hay interfaz preferida', () => {
    expect(getLocalIpv4({ enp3s0: [ipv4('10.0.0.5')] })).toBe('10.0.0.5')
  })

  it('devuelve null sin red', () => {
    expect(getLocalIpv4({ lo: [ipv4('127.0.0.1', true)] })).toBeNull()
  })
})
