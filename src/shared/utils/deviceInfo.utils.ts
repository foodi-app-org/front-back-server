import crypto from 'crypto'
import os from 'os'

/**
 * System-level device information (server-side)
 */
export interface DeviceInfo {
  cpuModel: string
  platform: NodeJS.Platform
  cpuArchitecture: string
  totalMemory: number // in GB
  freeMemory: number // in GB
  hostname: string
  release: string
  uptime: number
  userInfo: os.UserInfo<string>
  networkInterfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>
}

/**
 * Browser/device information extracted from User-Agent
 */
export interface BrowserInfo {
  name: string
  short_name: string
  version: string
  family: string
  platform: string
  device: 'Mobile' | 'Tablet' | 'Desktop'
  os: string
  model: string
}

/**
 * Extended device/browser info with fingerprint & bot detection
 */
export interface ExtendedBrowserInfo extends BrowserInfo {
  ip?: string
  deviceId: string
  isBot: boolean
}

/**
 * Get system/server device info (backend machine)
 */
export function getDeviceInfo(): DeviceInfo {
  return {
    cpuModel: os.cpus()[0]?.model || 'Unknown',
    platform: os.platform(),
    cpuArchitecture: os.arch(),
    totalMemory: +(os.totalmem() / (1024 ** 3)).toFixed(2),
    freeMemory: +(os.freemem() / (1024 ** 3)).toFixed(2),
    hostname: os.hostname(),
    release: os.release(),
    uptime: os.uptime(),
    userInfo: os.userInfo(),
    networkInterfaces: os.networkInterfaces()
  }
}

/**
 * Parse User-Agent string to extract client device/browser info
 */
export function parseExtendedUserAgent(userAgent: string, ip?: string): ExtendedBrowserInfo {
  const browser = detectBrowser(userAgent)
  const os = normalizeOS(detectOperatingSystem(userAgent))
  const model = detectDeviceModel(userAgent)

  // Only what the client sends: the server CPU, hostname or platform say nothing about the device.
  return {
    name: browser.name,
    short_name: detectOsVersion(userAgent, os),
    version: browser.version,
    family: browser.family,
    platform: os,
    device: detectDeviceType(userAgent),
    os,
    model,
    ip,
    deviceId: crypto.createHash('sha256').update(`${userAgent}-${ip ?? ''}`).digest('hex'),
    isBot: isBot(userAgent)
  }
}

/** Readable name of a client device, e.g. "Chrome en macOS" or "Safari en iPhone". */
export function clientDeviceName(info: Pick<BrowserInfo, 'name' | 'os' | 'model'>): string {
  const browser = info.name !== 'Unknown' ? info.name : 'Navegador'
  const where = info.model !== 'Unknown' ? info.model : info.os

  return where !== 'Unknown' ? `${browser} en ${where}` : browser
}

/** OS version from the User-Agent ("14", "10/11", "17.2"), empty when absent or frozen by the browser. */
function detectOsVersion(userAgent: string, os: string): string {
  const pattern: Record<string, RegExp> = {
    Android: /Android ([0-9.]+)/,
    iOS: /OS ([0-9_]+) like Mac OS X/,
    Windows: /Windows NT ([0-9.]+)/
  }
  const match = pattern[os] ? userAgent.match(pattern[os]) : null

  if (!match) return ''
  if (os === 'Windows') return match[1] === '10.0' ? '10/11' : match[1]

  return match[1].replace(/_/g, '.')
}

/**
 * Detect client device type
 */
function detectDeviceType(userAgent: string): 'Mobile' | 'Tablet' | 'Desktop' {
  if (/iPad|Tablet/i.test(userAgent) || (/Android/i.test(userAgent) && !/Mobile/i.test(userAgent))) return 'Tablet'
  if (/Mobile|Android|iPhone|iPod|Windows Phone/i.test(userAgent)) return 'Mobile'

  return 'Desktop'
}

const DEVICE_MODEL_PATTERNS: Record<string, RegExp> = {
  iPhone: /iPhone/i,
  iPad: /iPad/i,
  SamsungGalaxy: /Samsung Galaxy/i,
  Pixel: /Pixel/i,
  Huawei: /Huawei/i,
  Xiaomi: /\bMi \w|Redmi|Xiaomi/i,
  OnePlus: /OnePlus/i
}

/**
 * Detect device model from User-Agent
 */
function detectDeviceModel(userAgent: string): string {
  for (const [model, pattern] of Object.entries(DEVICE_MODEL_PATTERNS)) {
    if (pattern.test(userAgent)) return model
  }

  return 'Unknown'
}

// Order matters: Chromium-based UAs also carry "Chrome/" and Chrome carries "Safari".
const BROWSER_PATTERNS: Record<string, RegExp> = {
  Edge: /Edg(?:e|A|iOS)?\/([0-9.]+)/,
  Opera: /(?:OPR|OPT)\/([0-9.]+)/,
  SamsungBrowser: /SamsungBrowser\/([0-9.]+)/,
  Brave: /Brave\/([0-9.]+)/,
  Vivaldi: /Vivaldi\/([0-9.]+)/,
  Electron: /Electron\/([0-9.]+)/,
  Chrome: /(?:Chrome|CriOS)\/([0-9.]+)/,
  Firefox: /(?:Firefox|FxiOS)\/([0-9.]+)/,
  Safari: /Version\/([0-9.]+).*Safari/,
  IE: /(?:MSIE |Trident\/.*rv:)([0-9.]+)/
}

/**
 * Detect browser info from User-Agent
 */
function detectBrowser(userAgent: string): { name: string; version: string; family: string } {
  for (const [name, pattern] of Object.entries(BROWSER_PATTERNS)) {
    const match = userAgent.match(pattern)

    if (match) return { name, version: match[1], family: name }
  }

  return { name: 'Unknown', version: 'Unknown', family: 'Unknown' }
}

// Order matters: Android UAs contain "Linux" and iOS UAs contain "Mac OS X".
const OS_PATTERNS: Record<string, RegExp> = {
  Windows: /Windows/i,
  iOS: /iPhone|iPad|iPod/i,
  Android: /Android/i,
  macOS: /Macintosh|Mac OS X/i,
  ChromeOS: /CrOS/i,
  Linux: /Linux/i
}

/**
 * Detect operating system from User-Agent
 */
function detectOperatingSystem(userAgent: string): string {
  for (const [os, pattern] of Object.entries(OS_PATTERNS)) {
    if (pattern.test(userAgent)) return os
  }

  return 'Unknown'
}

/**
 * Normalize OS names for consistency
 */
function normalizeOS(os: string): string {
  const map: Record<string, string> = {
    'Macintosh': 'macOS',
    'Mac OS X': 'macOS'
  }

  return map[os] || os
}

/**
 * Detect if User-Agent belongs to a bot/crawler
 */
function isBot(userAgent: string): boolean {
  return /bot|crawl|spider|slurp|bing|yandex/i.test(userAgent)
}
