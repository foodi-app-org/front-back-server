import type { ProgramAchievement, ProgramDefinition } from './program'
import type { RewardRule } from './rule-engine'

/**
 * Initial official program (version 1), installed by the bootstrap migration.
 * FROZEN: later changes are published as new program versions, never by editing this file,
 * because tenants already bootstrapped keep this exact definition as their history.
 */
const lifetime = (metric: string, value: string, unit: 'count' | 'COP_minor' = 'count'): RewardRule =>
  ({ metric, op: 'gte', value, unit, window: { kind: 'lifetime' } })

type Seed = Omit<ProgramAchievement, 'frequency' | 'validation' | 'status' | 'onEligibilityLoss' | 'unlocks'> &
  Partial<Pick<ProgramAchievement, 'validation' | 'status' | 'unlocks' | 'draftReason' | 'requiresFeature'>>
const achievement = (seed: Seed): ProgramAchievement => ({
  frequency: 'ONCE', validation: 'IMMEDIATE', status: 'ACTIVE', onEligibilityLoss: 'KEEP', unlocks: [], ...seed
})

export const DEFAULT_PROGRAM_V1: ProgramDefinition = Object.freeze({
  code: 'default',
  name: 'Programa de evolución comercial',
  currency: 'COP',
  levels: [
    { code: 'beginner', name: 'Principiante', description: 'Tu comercio está listo para empezar.', minXp: '0', color: '#8a94a6', icon: 'seedling', rarity: 'common', requires: [] },
    { code: 'iron', name: 'Hierro', description: 'Tu primera conquista: el comercio ya vende.', minXp: '100', color: '#6b7a8f', icon: 'shield', rarity: 'common', requires: ['first_sale'] },
    { code: 'bronze', name: 'Bronce', description: 'Tu comercio comienza a consolidarse.', minXp: '500', color: '#b0703c', icon: 'shield', rarity: 'common', requires: [] },
    { code: 'silver', name: 'Plata', description: 'Operación constante y ordenada.', minXp: '1500', color: '#9aa7b8', icon: 'shield', rarity: 'rare', requires: [] },
    { code: 'gold', name: 'Oro', description: 'Un comercio sólido y en crecimiento.', minXp: '5000', color: '#d4a017', icon: 'crown', rarity: 'rare', requires: [] },
    { code: 'platinum', name: 'Platino', description: 'Referente de operación en la plataforma.', minXp: '10000', color: '#5fb3b3', icon: 'crown', rarity: 'epic', requires: [] },
    { code: 'diamond', name: 'Diamante', description: 'Excelencia comercial sostenida.', minXp: '25000', color: '#4f8ef7', icon: 'gem', rarity: 'epic', requires: [] },
    { code: 'legend', name: 'Leyenda', description: 'Lo más alto de la evolución comercial.', minXp: '50000', color: '#9b59d0', icon: 'trophy', rarity: 'legendary', requires: [] }
  ],
  achievements: [
    achievement({ code: 'first_sale', name: 'Primera venta', description: 'Registra tu primera venta efectiva.', category: 'sales', icon: 'cart', color: '#16a34a', shape: 'circle', rarity: 'common', xp: 100, rule: lifetime('sales.effective.count', '1'), unlocks: ['whatsapp.access', 'employees.invite'] }),
    achievement({ code: 'first_steps', name: 'Primer paso', description: 'Completa 10 ventas efectivas.', category: 'sales', icon: 'footprints', color: '#c2771c', shape: 'circle', rarity: 'common', xp: 100, rule: lifetime('sales.effective.count', '10') }),
    achievement({ code: 'unstoppable', name: 'Imparable', description: 'Completa 100 ventas efectivas.', category: 'sales', icon: 'bolt', color: '#ea580c', shape: 'shield', rarity: 'rare', xp: 500, rule: lifetime('sales.effective.count', '100') }),
    achievement({ code: 'expert_merchant', name: 'Comerciante experto', description: 'Completa 1.000 ventas efectivas.', category: 'sales', icon: 'medal', color: '#7c3aed', shape: 'shield', rarity: 'epic', xp: 1500, rule: lifetime('sales.effective.count', '1000') }),
    achievement({ code: 'legend_merchant', name: 'Leyenda comercial', description: 'Completa 10.000 ventas efectivas.', category: 'sales', icon: 'trophy', color: '#b45309', shape: 'star', rarity: 'legendary', xp: 5000, rule: lifetime('sales.effective.count', '10000') }),
    achievement({ code: 'millionaire', name: 'Millonario', description: 'Alcanza $1.000.000 COP en ventas netas efectivas.', category: 'finance', icon: 'coins', color: '#ca8a04', shape: 'hexagon', rarity: 'rare', xp: 300, rule: lifetime('sales.net.amount', '100000000', 'COP_minor') }),
    achievement({ code: 'inventory_master', name: 'Inventario maestro', description: 'Ten 100 productos activos.', category: 'inventory', icon: 'boxes', color: '#2563eb', shape: 'hexagon', rarity: 'rare', xp: 300, validation: 'PERIODIC', rule: lifetime('products.active.count', '100') }),
    achievement({ code: 'organized_store', name: 'Comercio organizado', description: 'Registra 50 productos con código de barras válido.', category: 'inventory', icon: 'barcode', color: '#0891b2', shape: 'hexagon', rarity: 'common', xp: 150, validation: 'PERIODIC', rule: lifetime('products.barcode.count', '50') }),
    achievement({ code: 'perfect_cash', name: 'Caja perfecta', description: 'Cierra 10 sesiones de caja sin diferencias.', category: 'finance', icon: 'cash', color: '#059669', shape: 'circle', rarity: 'rare', xp: 250, validation: 'PERIODIC', rule: lifetime('cash.sessions.balanced.count', '10') }),
    achievement({ code: 'connected_team', name: 'Equipo conectado', description: 'Ten 3 empleados activos.', category: 'employees', icon: 'users', color: '#db2777', shape: 'circle', rarity: 'common', xp: 200, validation: 'PERIODIC', rule: lifetime('employees.active.count', '3'), requiresFeature: 'employees.invite' }),
    achievement({ code: 'on_fire', name: 'En racha', description: 'Vende 7 días calendario consecutivos.', category: 'consistency', icon: 'flame', color: '#dc2626', shape: 'star', rarity: 'rare', xp: 150, rule: lifetime('sales.active_days.streak', '7') }),
    achievement({ code: 'steady', name: 'Constancia comercial', description: 'Acumula 30 días con ventas efectivas.', category: 'consistency', icon: 'calendar', color: '#9333ea', shape: 'star', rarity: 'epic', xp: 500, rule: lifetime('sales.active_days.count', '30') }),
    achievement({ code: 'veteran', name: 'Comercio veterano', description: 'Cumple un año en la plataforma con ventas registradas.', category: 'trajectory', icon: 'hourglass', color: '#475569', shape: 'shield', rarity: 'epic', xp: 1000, validation: 'PERIODIC', rule: { all: [lifetime('store.age.days', '365'), lifetime('sales.effective.count', '1')] } }),
    achievement({ code: 'connected', name: 'Conectado', description: 'Conecta correctamente el WhatsApp del comercio.', category: 'technology', icon: 'whatsapp', color: '#22c55e', shape: 'circle', rarity: 'common', xp: 100, validation: 'PERIODIC', rule: lifetime('whatsapp.ready.count', '1'), requiresFeature: 'whatsapp.access' }),
    achievement({ code: 'visionary', name: 'Visionario', description: 'Completa la primera temporada.', category: 'seasons', icon: 'telescope', color: '#0ea5e9', shape: 'star', rarity: 'legendary', xp: 500, status: 'DRAFT', draftReason: 'Las temporadas aún no existen: falta la métrica season.completed.', rule: lifetime('sales.effective.count', '1') })
  ],
  features: [
    {
      key: 'whatsapp.access', name: 'WhatsApp', description: 'Conecta el WhatsApp del comercio y escribe a tus clientes.', icon: 'whatsapp',
      lockedTitle: 'Conecta con tus clientes', lockedDescription: 'Completa tu primera venta efectiva y desbloquea el módulo de WhatsApp para tu comercio.',
      actionLabel: 'Ir a ventas', actionHref: '/sales', unlockedBy: 'first_sale', duration: 'PERMANENT', revocation: 'FRAUD_ONLY'
    },
    {
      key: 'employees.invite', name: 'Invitar empleados', description: 'Invita a tu equipo con roles y permisos.', icon: 'users',
      lockedTitle: 'Haz crecer tu equipo', lockedDescription: 'Registra tu primera venta efectiva para habilitar las invitaciones a empleados.',
      actionLabel: 'Ir a ventas', actionHref: '/sales', unlockedBy: 'first_sale', duration: 'PERMANENT', revocation: 'FRAUD_ONLY'
    }
  ]
} as ProgramDefinition)
