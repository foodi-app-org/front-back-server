/** @jest-environment node */
import type os from 'node:os'

import { getLocalIpv4, trustedLanOrigin } from './network.utils'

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

describe('lanHostname / isDevLanOrigin', () => {
  const { lanHostname, isDevLanOrigin } = jest.requireActual('./network.utils')

  it('convierte IPs privadas en un host con dominio (enlazable en WhatsApp)', () => {
    expect(lanHostname('192.168.40.7', 'nip.io')).toBe('192-168-40-7.nip.io')
    expect(lanHostname('10.0.0.5', 'nip.io')).toBe('10-0-0-5.nip.io')
    expect(lanHostname('8.8.8.8', 'nip.io')).toBe('8.8.8.8')
    expect(lanHostname('192.168.40.7', 'off')).toBe('192.168.40.7')
  })

  it('solo acepta orígenes LAN privados por IP o nip.io', () => {
    expect(isDevLanOrigin('http://192.168.40.7:3000')).toBe(true)
    expect(isDevLanOrigin('http://192-168-40-7.nip.io:3000')).toBe(true)
    expect(isDevLanOrigin('http://8-8-8-8.nip.io:3000')).toBe(false)
    expect(isDevLanOrigin('http://evil.com')).toBe(false)
    expect(isDevLanOrigin('http://192-168-40-7.nip.io.evil.com')).toBe(false)
    expect(isDevLanOrigin('https://192.168.40.7')).toBe(false)
  })
})

describe('trustedLanOrigin', () => {
  it('acepta el origen http y el https del gateway de red local', () => {
    expect(trustedLanOrigin('http://192.168.10.10:62352')).toBe('http://192.168.10.10:62352')
    expect(trustedLanOrigin('https://192.168.10.10:62353')).toBe('https://192.168.10.10:62353')
  })

  it('rechaza lo que no es exactamente un origen web', () => {
    for (const value of [
      null, undefined, '', 'no-es-url', 'ftp://192.168.10.10:21', 'javascript:alert(1)',
      'https://192.168.10.10:62353/', 'https://192.168.10.10:62353/ruta', 'https://user:pass@192.168.10.10:62353',
      'HTTPS://192.168.10.10:62353', 'https://192.168.10.10:62353?x=1'
    ]) expect(trustedLanOrigin(value)).toBeNull()
  })
})
