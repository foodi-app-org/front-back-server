import { identify } from '../domain/model-profiles'
import {
 Device, PrinterProfile, PrinterReason, PrinterState
} from '../domain/types'

/** Compatibility view over the model registry. Never sends bytes. */
export function classifyPrinter(device: Pick<Device, 'name' | 'description'>): 'thermal-candidate' | 'unverified' | 'non-receipt' {
  const { protocol } = identify(device)

  return protocol === 'escpos' ? 'thermal-candidate' : protocol === 'unknown' ? 'unverified' : 'non-receipt'
}

// macOS CUPS localizes lpstat text even with LC_ALL=C; use only locale-independent outputs.
export function parseCupsNames(output: string): string[] {
  return [...new Set(output.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/\s/.test(l)))]
}

/** `lpoptions -p <name>` prints key=value pairs; values may be quoted with spaces. */
export function parseLpoptions(output: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([\w-]+)=(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|(\S*))/g

  for (let m = re.exec(output); m; m = re.exec(output)) out[m[1]] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/\\(.)/g, '$1')

  return out
}

/** `lpstat -d` text is localized, but always ends with ": <name>" when a default exists. */
export function parseCupsDefault(output: string): string | undefined {
  return /:\s*(\S+)\s*$/.exec(output.trim())?.[1]
}

const cupsReasonMap: Array<[RegExp, PrinterReason]> = [
  [/^media-(?:empty|needed)/, 'paper-out'], [/^media-low/, 'paper-low'], [/^(?:cover|door|interlock)-open/, 'cover-open'],
  [/^media-jam/, 'jam'], [/^cutter-/, 'cutter-error'], [/^offline/, 'offline'], [/^(?:paused|stopped)/, 'paused']
]

/** IPP printer-state-reasons → normalized reasons. Unknown keywords are kept as 'other'. */
export function normalizeCupsReasons(value: string | undefined): PrinterReason[] {
  if (!value || value === 'none') return []
  const out = new Set<PrinterReason>()

  for (const raw of value.split(',').map(s => s.trim()).filter(Boolean)) {
    if (raw === 'none') continue
    out.add(cupsReasonMap.find(([re]) => re.test(raw))?.[1] ?? 'other')
  }

  return [...out]
}

/** IPP printer-state: 3 idle, 4 processing, 5 stopped. A stopped queue holds jobs forever. */
export function cupsState(options: Record<string, string>): Pick<Device, 'state' | 'stateReason' | 'reasons'> {
  const raw = options['printer-state-reasons'] && options['printer-state-reasons'] !== 'none' ? options['printer-state-reasons'] : undefined
  const reasons = normalizeCupsReasons(raw)
  const s = options['printer-state']
  const state: PrinterState = s === '5' ? 'stopped' : reasons.includes('offline') ? 'offline' : s === '4' ? 'busy' : s === '3' ? 'ready' : 'unknown'

  return { state, stateReason: raw, reasons }
}

export function cupsDevice(name: string, options: Record<string, string>, profile: PrinterProfile, defaultName?: string): Device {
  let uri = options['device-uri'] ?? ''

  try { uri = decodeURIComponent(uri) } catch { /* malformed escape: keep the raw URI as description text */ }
  const description = [options['printer-info'], options['printer-make-and-model'], uri.replace(/[?#].*$/, '')].filter(v => v && v !== name).join(' ')
  const transient = /\._(?:ipps?|printer|pdl-datastream)\._tcp\.local|^dnssd:/i.test(uri)

  return { name, target: name, transport: 'cups', profile, description, isDefault: name === defaultName, ...(transient ? { transient } : {}), ...cupsState(options) }
}

// Win32_Printer.PrinterStatus and DetectedErrorState (documented CIM values).
const winStatus: Record<number, PrinterState> = { 3: 'ready', 4: 'busy', 5: 'busy', 6: 'stopped', 7: 'offline' }
const winError: Record<number, PrinterReason> = { 3: 'paper-low', 4: 'paper-out', 7: 'cover-open', 8: 'jam', 9: 'offline' }

export function parseWindowsPrinters(output: string, profile: PrinterProfile): Device[] {
  const data: unknown = JSON.parse(output || '[]')

  if (!Array.isArray(data)) throw Error('Invalid printer discovery output')

  return data.flatMap(item => {
    if (!item || typeof item.Name !== 'string' || !item.Name.trim()) return []
    const description = [item.DriverName, item.Comment, item.PortName].filter(v => typeof v === 'string' && v).join(' ')
    const reason = winError[Number(item.DetectedErrorState)]
    // WorkOffline is often stale for USB printers; informational only, the spooler still queues.
    const state: PrinterState = item.WorkOffline === true ? 'offline' : winStatus[Number(item.PrinterStatus)] ?? 'unknown'
    // The legacy server listed ShareName: keep it as alias so stored names still resolve.
    const aliases = typeof item.ShareName === 'string' && item.ShareName && item.ShareName !== item.Name ? [item.ShareName] : undefined

    return [{ name: item.Name, target: item.Name, transport: 'windows' as const, profile, description, isDefault: item.Default === true, state, reasons: reason ? [reason] : [], aliases }]
  })
}
