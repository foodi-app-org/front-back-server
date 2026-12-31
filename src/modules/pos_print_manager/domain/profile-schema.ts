import { PrinterProfile, Protocol } from './types'
import {
 choice, int, object, string
} from './validation'

const codePageIds = { cp437: 0, cp850: 2, cp858: 19, cp1252: 16 } as const
const protocols: readonly Protocol[] = ['escpos', 'star-prnt', 'star-line', 'zpl', 'tspl', 'cpcl', 'office', 'unknown']

/** Validates a partial profile (config.json, env, API). Unknown keys are rejected. */
export function parseProfilePatch(raw: unknown): Partial<PrinterProfile> {
  const p = object(raw)
  const out: Partial<PrinterProfile> = {}
  const known = new Set(['widthDots', 'codePage', 'codePageId', 'cut', 'cutFeed', 'autoCut', 'drawer', 'raster', 'unicodeFont', 'replaceUnsupported', 'kanjiOff', 'qr', 'dither', 'threshold'])

  for (const key of Object.keys(p)) if (!known.has(key)) throw Error(`Unknown profile key: ${key}`)
  if (p.widthDots !== undefined) out.widthDots = int(p.widthDots, 'widthDots', 128, 832)
  if (p.codePage !== undefined) out.codePage = choice(p.codePage, ['cp437', 'cp850', 'cp858', 'cp1252'] as const, 'codePage')
  if (p.codePageId !== undefined) out.codePageId = int(p.codePageId, 'codePageId', 0, 255)
  else if (out.codePage !== undefined) out.codePageId = codePageIds[out.codePage]
  if (p.cut !== undefined) out.cut = choice(p.cut, ['full', 'partial', 'none'] as const, 'cut')
  if (p.cutFeed !== undefined) out.cutFeed = int(p.cutFeed, 'cutFeed', 0, 20)
  if (p.autoCut !== undefined) out.autoCut = choice(p.autoCut, ['if-missing', 'never'] as const, 'autoCut')
  if (p.raster !== undefined) out.raster = choice(p.raster, ['gs-v0', 'esc-star'] as const, 'raster')
  if (p.qr !== undefined) out.qr = choice(p.qr, ['native', 'raster'] as const, 'qr')
  if (p.dither !== undefined) out.dither = choice(p.dither, ['threshold', 'floyd-steinberg'] as const, 'dither')
  if (p.threshold !== undefined) out.threshold = int(p.threshold, 'threshold', 1, 254)
  if (p.unicodeFont !== undefined) {
    out.unicodeFont = string(p.unicodeFont, 'unicodeFont', 80)
    if (!/^[\p{L}\p{N} ,_-]+$/u.test(out.unicodeFont)) throw Error('Invalid unicodeFont')
  }
  for (const k of ['drawer', 'replaceUnsupported', 'kanjiOff'] as const) {
    if (p[k] === undefined) continue
    if (typeof p[k] !== 'boolean') throw Error(`Invalid ${k}`)
    out[k] = p[k] as boolean
  }

  return out
}

export const parseProtocol = (v: unknown): Protocol => choice(v, protocols, 'protocol')
