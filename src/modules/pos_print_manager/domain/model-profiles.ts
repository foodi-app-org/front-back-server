import {
 Device, PrinterProfile, Protocol
} from './types'

/**
 * Known models. Data for documented entries comes from ReceiptPrinterEncoder
 * (github.com/NielsLeenheer/ReceiptPrinterEncoder, data/printers, MIT): language,
 * Font A columns (→ printable dots), cutter feed and native QR support.
 * New models are added here or in config.json `models` without touching encoder/transports.
 */
export interface ModelEntry {
  id: string
  /** Case-insensitive pattern matched against "name description" with `_` turned into spaces. */
  match: string
  protocol: Protocol
  profile?: Partial<PrinterProfile>
  /** documented: vendor data; estimated: heuristic by naming. */
  source: 'documented' | 'estimated'
  /** User-supplied entries: `match` is "kw1|kw2" literal keywords (case-insensitive substring), never a regex. */
  literal?: boolean
}

const cols = (n: 32 | 42 | 44 | 48): number => ({ 32: 384, 42: 512, 44: 528, 48: 576 }[n])

export const builtinModels: readonly ModelEntry[] = [
  // Non ESC/POS protocols first: never send ESC/POS to them.
  { id: 'star-prnt', match: '\\b(?:tsp1\\d\\d\\w*|tsp143\\w*|mc[\\s-]*print\\d?|mpop|sm[\\s-]*l200)\\b|starprnt', protocol: 'star-prnt', source: 'documented' },
  { id: 'star-line', match: '\\bstar\\b.*\\btsp(?:6|7|8)\\d\\d|\\btsp(?:6|7|8)\\d\\d', protocol: 'star-line', source: 'documented' },
  { id: 'zpl', match: '\\b(?:zebra|zpl|zdesigner)\\b', protocol: 'zpl', source: 'estimated' },
  { id: 'tspl', match: '\\b(?:tspl|tsc|label|etiquetas?|xp[\\s-]*(?:3\\d\\d|4\\d\\d)b)\\b', protocol: 'tspl', source: 'estimated' },
  { id: 'cpcl', match: '\\bcpcl\\b', protocol: 'cpcl', source: 'estimated' },
  { id: 'office', match: '\\b(?:pdf|xps|onenote|fax|airprint|laserjet|officejet|deskjet|inkjet|laser|dymo|brother[\\s-]*ql|bixolon[\\s-]*slp|envy|pixma|ecotank|workforce)\\b', protocol: 'office', source: 'estimated' },
  // Documented ESC/POS models.
  { id: 'epson-tm-t88-legacy', match: '\\btm[\\s-]*t88(?:ii|iii)\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4, qr: 'raster' } },
  { id: 'epson-tm-t88', match: '\\btm[\\s-]*t88', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4 } },
  { id: 'epson-tm-t70', match: '\\btm[\\s-]*t70', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4 } },
  { id: 'epson-tm-p20', match: '\\btm[\\s-]*p20', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(32), cut: 'none' } },
  { id: 'epson-tm-t20-m30', match: '\\btm[\\s-]*(?:t20|m30)', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cutFeed: 4 } },
  { id: 'bixolon-srp350-legacy', match: '\\bsrp[\\s-]*350(?!\\s*iii)\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4, qr: 'raster' } },
  { id: 'bixolon-srp350iii', match: '\\bsrp[\\s-]*350\\s*iii', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4 } },
  { id: 'citizen-ct-s310ii', match: '\\bct[\\s-]*s310', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cutFeed: 3, codePage: 'cp858', codePageId: 2 } },
  { id: 'xprinter-80', match: '\\bxp[\\s-]*(?:n160|t80)', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cutFeed: 4 } },
  { id: 'pos-5890', match: '\\bpos[\\s-]*5890|\\bzj[\\s-]*5890', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(32), cut: 'none' } },
  { id: 'pos-8360', match: '\\bpos[\\s-]*8360', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cutFeed: 4 } },
  { id: 'sunmi-80', match: '\\bsunmi\\b.*\\bp3\\s*mix', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cut: 'none' } },
  { id: 'sunmi', match: '\\bsunmi\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(32), cut: 'none' } },
  { id: 'fujitsu-fp1000', match: '\\bfp[\\s-]*1000', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cutFeed: 4 } },
  { id: 'hp-a779', match: '\\ba779\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(44), cutFeed: 4 } },
  { id: 'metapace-t1', match: '\\bmetapace\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(42), cutFeed: 4, qr: 'raster' } },
  { id: 'mpt-ii', match: '\\bmpt[\\s-]*ii\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(48), cut: 'none' } },
  { id: 'youku-58t', match: '\\byouku\\b', protocol: 'escpos', source: 'documented', profile: { widthDots: cols(32), cut: 'none' } },
  // Brand/keyword heuristics: ESC/POS is likely, model unknown.
  { id: 'escpos-generic', match: '\\b(?:esc[\\s/.-]*pos|receipt|thermal|t[eé]rmica|ticket(?:era)?|digital[\\s-]*pos|x[\\s-]*printer|gprinter|rongta|zjiang|hprt|3nstar|sewoo|posiflex|posbank|bematech|jaltech|goojprt|munbyn|pt[\\s-]*210|ec[\\s-]*line|epson|bixolon[\\s-]*srp|citizen[\\s-]*ct[\\s-]*s|sat[\\s-]*(?:15|22)\\w*)\\b|\\b(?:dig|pos|xp|rp)[\\s-]*(?:58|76|80)', protocol: 'escpos', source: 'estimated' }
]

export const deviceText = (device: Pick<Device, 'name' | 'description'>): string =>
  `${device.name} ${device.description ?? ''}`.replace(/_/g, ' ').toLowerCase()

export interface Identification {
  protocol: Protocol
  model?: string
  source: 'documented' | 'estimated' | 'none'
  profile: Partial<PrinterProfile>
}

const compiled = new WeakMap<ModelEntry, RegExp>()
const regexOf = (entry: ModelEntry): RegExp => {
  let re = compiled.get(entry)

  if (!re) { re = new RegExp(entry.match, 'i'); compiled.set(entry, re) }

  return re
}

/** First match wins; custom models (config.json) are checked before built-ins. */
export function identify(device: Pick<Device, 'name' | 'description'>, extra: readonly ModelEntry[] = []): Identification {
  const text = deviceText(device)

  for (const entry of [...extra, ...builtinModels]) {
    const hit = entry.literal ? entry.match.toLowerCase().split('|').some(k => text.includes(k.trim().replace(/_/g, ' '))) : regexOf(entry).test(text)

    if (hit) return { protocol: entry.protocol, model: entry.id, source: entry.source, profile: entry.profile ?? {} }
  }

  return { protocol: 'unknown', source: 'none', profile: {} }
}

/** Paper width only from explicit naming (58/80 mm); never cutter or drawer. */
export function estimateWidth(device: Pick<Device, 'name' | 'description'>): number | undefined {
  const text = deviceText(device)

  if (/(?:\b58\s*mm\b|\b(?:pos|dig|xp|rp)[\s-]*58|\b2\s*inch\b)/.test(text)) return 384
  if (/(?:\b80\s*mm\b|\b(?:pos|dig|xp|rp)[\s-]*80|\b3\s*inch\b)/.test(text)) return 576

  return undefined
}

/** Printable by the ESC/POS encoder; 'unknown' is allowed (most OS queues of receipt printers have generic names). */
export const printableProtocol = (protocol: Protocol): boolean => protocol === 'escpos' || protocol === 'unknown'
