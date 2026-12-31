import type { ProgramDefinition, ProgramFeature } from './program'

/** Achievement that grants WhatsApp and invitations; Instagram follows the same rule. */
const UNLOCKER = 'first_sale'

export const INSTAGRAM_FEATURE: Readonly<ProgramFeature> = Object.freeze({
  key: 'media.instagram',
  name: 'Fotos de Instagram',
  description: 'Usa las fotos de tu Instagram en tus productos.',
  icon: 'image',
  lockedTitle: 'Trae tus fotos de Instagram',
  lockedDescription: 'Registra tu primera venta efectiva para usar las fotos de tu Instagram en tus productos.',
  actionLabel: 'Ir a ventas',
  actionHref: '/sales',
  unlockedBy: UNLOCKER,
  duration: 'PERMANENT',
  revocation: 'FRAUD_ONLY'
})

/**
 * The same program plus the Instagram feature; everything the merchant or an operator changed is
 * kept. Returns the input untouched when it already has the feature, or when the program has no
 * active first-sale achievement to grant it (the feature then stays unmanaged, i.e. open).
 */
export function withInstagramFeature (program: ProgramDefinition): ProgramDefinition {
  if (program.features.some(f => f.key === INSTAGRAM_FEATURE.key)) return program
  if (!program.achievements.some(a => a.code === UNLOCKER && a.status === 'ACTIVE')) return program

  return {
    ...program,
    achievements: program.achievements.map(a => a.code === UNLOCKER ? { ...a, unlocks: [...a.unlocks, INSTAGRAM_FEATURE.key] } : a),
    features: [...program.features, { ...INSTAGRAM_FEATURE }]
  }
}
