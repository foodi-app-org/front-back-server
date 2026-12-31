/** @jest-environment node */
import { resolveProfile } from '../application/profiles'
import { identify } from '../domain/model-profiles'
import { defaultProfile } from '../domain/types'
import {
 classifyPrinter, cupsDevice, cupsState, normalizeCupsReasons, parseCupsDefault, parseCupsNames, parseLpoptions, parseWindowsPrinters
} from '../infrastructure/discovery'
import { CupsDriver } from '../infrastructure/drivers'
import { run } from '../infrastructure/process'

// Real macOS output (Spanish UI). lpstat ignores LC_ALL=C there; lpoptions is key=value in any language.
const LPOPTIONS = 'copies=1 device-uri=usb://Xprinter/USB%20Printer%20Port?serial=A630D1656002 printer-info=\'Xprinter USB Printer Port\' printer-is-shared=false printer-location=\'Mac mini\' printer-make-and-model=\'Generic PostScript Printer\' printer-state=3 printer-state-reasons=none'
const DEFAULTS = {
  es: 'destino por omisión del sistema: Xprinter_USB_Printer_Port',
  en: 'system default destination: Xprinter_USB_Printer_Port',
  pt: 'destino padrão do sistema: Xprinter_USB_Printer_Port',
  none: 'no system default destination'
}

describe('CUPS discovery is locale independent', () => {
  it.each(['es', 'en', 'pt'] as const)('parses the default destination in %s', lang => {
    expect(parseCupsDefault(DEFAULTS[lang])).toBe('Xprinter_USB_Printer_Port')
  })
  it('handles no default, names and quoted options', () => {
    expect(parseCupsDefault(DEFAULTS.none)).toBeUndefined()
    expect(parseCupsNames('Xprinter_USB_Printer_Port\nCocina\n\n')).toEqual(['Xprinter_USB_Printer_Port', 'Cocina'])
    const o = parseLpoptions(LPOPTIONS + ' printer-info="Caja \\"1\\""')

    expect(o['printer-make-and-model']).toBe('Generic PostScript Printer')
    expect(o['printer-info']).toBe('Caja "1"')
  })

  it('regression: Xprinter USB queue on macOS (es) is listed, default, ESC/POS', async () => {
    const calls: Array<{ cmd: string; args: string[]; input?: Buffer }> = []
    const runner = (async (cmd: string, args: string[], input?: Buffer) => {
      calls.push({ cmd, args, input })
      if (args[0] === '-e') return 'Xprinter_USB_Printer_Port\n'
      if (args[0] === '-d') return DEFAULTS.es
      if (args[0] === '-W') return 'Xprinter_USB_Printer_Port-39 operador 6144\nOtra-Cola-9 operador 6144\nXprinter_USB_Printer_Port-40 operador 6144\n'
      if (cmd.endsWith('lpoptions')) return LPOPTIONS

      return 'la solicitud es Xprinter_USB_Printer_Port-12 (1 archivo(s))'
    }) as typeof run
    const driver = new CupsDriver(defaultProfile, runner)
    const [device] = await driver.list()

    expect(device).toMatchObject({ name: 'Xprinter_USB_Printer_Port', transport: 'cups', isDefault: true, state: 'ready', reasons: [], pendingJobs: 2 })
    expect(identify(device).protocol).toBe('escpos')
    await driver.submit(device, Buffer.from([27, 64]), 'job-1')
    const lp = calls.at(-1)!

    expect(lp.args).toEqual(['-d', 'Xprinter_USB_Printer_Port', '-o', 'raw', '-t', 'POS-job-1', '--', '-'])
    expect(lp.input).toEqual(Buffer.from([27, 64]))
  })

  it('empty printer list and renamed printer', async () => {
    expect(await new CupsDriver(defaultProfile, (async () => '') as typeof run).list()).toEqual([])
    const renamed = new CupsDriver(defaultProfile, (async (_c: string, args: string[]) => args[0] === '-e' ? 'Caja_Principal\n' : args[0] === '-d' ? DEFAULTS.en : LPOPTIONS) as typeof run)
    const [d] = await renamed.list()

    expect(d.name).toBe('Caja_Principal')
    expect(d.isDefault).toBe(false)
  })

  it('maps IPP state and reasons only from OS evidence', () => {
    expect(cupsState({ 'printer-state': '5', 'printer-state-reasons': 'paused' })).toMatchObject({ state: 'stopped', reasons: ['paused'] })
    expect(cupsState({ 'printer-state': '3', 'printer-state-reasons': 'offline-report' }).state).toBe('offline')
    expect(cupsState({}).state).toBe('unknown')
    expect(normalizeCupsReasons('media-empty-error,cover-open-warning,media-jam,cutter-failure,toner-low')).toEqual(['paper-out', 'cover-open', 'jam', 'cutter-error', 'other'])
    expect(cupsDevice('P', { 'printer-state': '4' }, defaultProfile).state).toBe('busy')
  })
})

describe('Windows discovery', () => {
  it('keeps ShareName as alias (legacy server listed shares) and maps status', () => {
    const out = JSON.stringify([
      { Name: 'POS-80C (copia 1)', ShareName: 'POS80', DriverName: 'POS-80C', PortName: 'USB001', Default: true, WorkOffline: false, PrinterStatus: 3, DetectedErrorState: 4 },
      { Name: 'Microsoft Print to PDF', PrinterStatus: 3 }, { Name: '' }, null
    ])
    const [pos, pdf] = parseWindowsPrinters(out, defaultProfile)

    expect(pos).toMatchObject({ name: 'POS-80C (copia 1)', aliases: ['POS80'], isDefault: true, state: 'ready', reasons: ['paper-out'] })
    expect(pos.description).toContain('USB001')
    expect(classifyPrinter(pdf)).toBe('non-receipt')
    expect(parseWindowsPrinters('', defaultProfile)).toEqual([])
    expect(() => parseWindowsPrinters('{"Name":"x"}', defaultProfile)).toThrow()
  })
})

describe('Protocol registry', () => {
  it.each([
    ['TSP143IIIU', 'star-prnt'], ['Star TSP650II', 'star-line'], ['Star mC-Print3', 'star-prnt'],
    ['ZDesigner GK420d', 'zpl'], ['Xprinter XP-365B', 'tspl'], ['HP LaserJet Pro', 'office'], ['Microsoft Print to PDF', 'office'],
    ['EPSON TM-T20III Receipt', 'escpos'], ['Xprinter_USB_Printer_Port', 'escpos'], ['POS-58', 'escpos'], ['Jaltech POS', 'escpos'],
    ['3nStar RPT008', 'escpos'], ['HPRT TP805', 'escpos'], ['USB Printer', 'unknown']
  ])('%s → %s', (name, protocol) => expect(identify({ name }).protocol).toBe(protocol))
})

describe('Profile resolution', () => {
  it('documented model wins over estimation; provenance is kept', () => {
    const r = resolveProfile({ name: 'EPSON TM-T88V' })

    expect(r.profile).toMatchObject({ widthDots: 512, cutFeed: 4 })
    expect(r.provenance).toMatchObject({ widthDots: 'documented', cutFeed: 'documented' })
    expect(r.model).toBe('epson-tm-t88')
  })
  it('generic names: conservative 58 mm estimate, 80 mm only from naming', () => {
    expect(resolveProfile({ name: 'Xprinter_USB_Printer_Port' })).toMatchObject({ profile: { widthDots: 384 }, provenance: { widthDots: 'default' } })
    const r = resolveProfile({ name: 'POS-80' })

    expect(r.profile.widthDots).toBe(576)
    expect(r.provenance.widthDots).toBe('estimated')
  })
  it('precedence: configured > env device > env global > documented', () => {
    const r = resolveProfile({ name: 'EPSON TM-T20III' }, { envGlobal: { widthDots: 384, cutFeed: 2 }, envDevice: { cutFeed: 5 }, configured: { widthDots: 512 } })

    expect(r.profile).toMatchObject({ widthDots: 512, cutFeed: 5 })
    expect(r.provenance).toMatchObject({ widthDots: 'configured', cutFeed: 'env' })
  })
  it('never infers a cash drawer; protocol can be overridden (Star in ESC/POS emulation)', () => {
    expect(resolveProfile({ name: 'Cash drawer POS-80' }).profile.drawer).toBe(false)
    expect(resolveProfile({ name: 'Star TSP650II' }, { protocol: 'escpos' }).protocol).toBe('escpos')
  })
  it('custom models from config.json are checked first', () => {
    const r = resolveProfile({ name: 'Mi Impresora Rara' }, { models: [{ id: 'rara', match: 'rara', protocol: 'escpos', source: 'documented', profile: { widthDots: 576, qr: 'raster' } }] })

    expect(r).toMatchObject({ model: 'rara', protocol: 'escpos', profile: { widthDots: 576, qr: 'raster' } })
  })
})

describe('transient (Bonjour) destinations', () => {
  it('flags a DNS-SD copy of a shared printer and not a local USB queue', () => {
    const profile = defaultProfile

    expect(cupsDevice('Copia', { 'device-uri': 'ipp://Xprinter%20USB%20Printer%20Port%20%40%20Mac%20mini._ipp._tcp.local./cups' }, profile).transient).toBe(true)
    expect(cupsDevice('Local', { 'device-uri': 'usb://Xprinter/USB%20Printer%20Port?serial=1' }, profile).transient).toBeUndefined()
  })
})
