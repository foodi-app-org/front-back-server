import {
 estimateWidth, identify, ModelEntry
} from '../domain/model-profiles'
import {
 defaultProfile, Device, PrinterProfile, ProfileKey, Protocol, Provenance
} from '../domain/types'

export interface ProfileSources {
  /** config.json → devices[name].profile */
  configured?: Partial<PrinterProfile>
  /** PRINT_MANAGER_PROFILES[name] */
  envDevice?: Partial<PrinterProfile>
  /** Keys explicitly set in PRINT_MANAGER_PROFILE */
  envGlobal?: Partial<PrinterProfile>
  /** config.json → devices[name].protocol (e.g. Star TSP650 switched to ESC/POS emulation) */
  protocol?: Protocol
  models?: readonly ModelEntry[]
}

export interface ResolvedProfile {
  profile: PrinterProfile
  provenance: Partial<Record<ProfileKey, Provenance>>
  protocol: Protocol
  model?: string
}

/**
 * Precedence (highest first): configured > env (device > global) > documented model > estimated width > default.
 * Drawer and cutter are never inferred from the name.
 */
export function resolveProfile(device: Pick<Device, 'name' | 'description'>, sources: ProfileSources = {}): ResolvedProfile {
  const id = identify(device, sources.models)
  const profile: PrinterProfile = { ...defaultProfile }
  const provenance: Partial<Record<ProfileKey, Provenance>> = {}
  const apply = (values: Partial<PrinterProfile> | undefined, origin: Provenance): void => {
    if (!values) return
    for (const key of Object.keys(values) as ProfileKey[]) {
      if (values[key] === undefined || !(key in profile)) continue
      Object.assign(profile, { [key]: values[key] })
      provenance[key] = origin
    }
  }
  const width = estimateWidth(device)

  if (width !== undefined) apply({ widthDots: width }, 'estimated')
  else if (id.source === 'none' || id.source === 'estimated') apply({ widthDots: 384 }, 'default') // conservative: fits 58 and 80 mm; not a paper estimate
  apply(withoutDrawer(id.profile), id.source === 'documented' ? 'documented' : 'estimated')
  apply(sources.envGlobal, 'env')
  apply(sources.envDevice, 'env')
  apply(sources.configured, 'configured')

  return { profile, provenance, protocol: sources.protocol ?? id.protocol, model: id.model }
}

const withoutDrawer = (p: Partial<PrinterProfile>): Partial<PrinterProfile> => {
  const { drawer: _drawer, ...rest } = p

  return rest
}
