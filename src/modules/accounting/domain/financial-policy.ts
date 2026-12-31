/** Propuesta por comercio. Nunca equivale a una política aprobada ni activa asientos. */
export const INVENTORY_NATURES = ['RAW_MATERIAL', 'MERCHANDISE', 'MATERIAL', 'SUPPLY', 'FINISHED_GOOD'] as const
export type InventoryNature = typeof INVENTORY_NATURES[number]
export const BUSINESS_TYPES = ['RESTAURANT', 'STORE', 'SUPERMARKET', 'SALON', 'MIXED'] as const
export interface FinancialPolicyProposal {
  version: 1
  status: 'DRAFT'
  accountingGroup: '1' | '2' | '3' | null
  businessType: typeof BUSINESS_TYPES[number] | null
  evidence: string
  inventoryAccounts: Array<{ nature: InventoryNature, accountId: string | null }>
  withholdingRules: Array<{
    kind: 'INCOME' | 'VAT' | 'ICA'
    direction: 'APPLIED' | 'RECEIVED'
    responsibility: 'PENDING' | 'AGENT' | 'NOT_AGENT'
    establishmentId: string
    municipalityCode: string
    activityCode: string
    rate: string
    validFrom: string
    validTo: string
    source: string
  }>
}
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('La propuesta financiera debe ser un objeto')

  return value as Record<string, unknown>
}
const keys = (value: Record<string, unknown>, allowed: string[]) => {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new Error('La propuesta contiene campos desconocidos')
}
const string = (value: unknown, limit = 500) => {
  if (typeof value !== 'string' || value.length > limit) throw new Error('Texto de configuración financiera inválido')
}

export const assertFinancialPolicyProposal = (input: unknown): void => {
  const value = record(input)

  keys(value, ['version', 'status', 'accountingGroup', 'businessType', 'evidence', 'inventoryAccounts', 'withholdingRules'])
  if (value.version !== 1 || value.status !== 'DRAFT') throw new Error('Esta ruta solo guarda propuestas: no permite aprobar políticas contables')
  if (value.accountingGroup !== null && !['1', '2', '3'].includes(value.accountingGroup as string)) throw new Error('Grupo contable inválido')
  if (value.businessType !== null && !(BUSINESS_TYPES as readonly unknown[]).includes(value.businessType)) throw new Error('Tipo de comercio inválido')
  string(value.evidence, 2000)
  if (!Array.isArray(value.inventoryAccounts) || value.inventoryAccounts.length > INVENTORY_NATURES.length) throw new Error('Clasificación del inventario inválida')
  const seen = new Set()

  for (const item of value.inventoryAccounts) {
    const row = record(item)

 keys(row, ['nature', 'accountId'])
    if (!(INVENTORY_NATURES as readonly unknown[]).includes(row.nature) || seen.has(row.nature)) throw new Error('Naturaleza de inventario desconocida o duplicada')
    seen.add(row.nature)
    if (row.accountId !== null) string(row.accountId, 100)
  }
  if (!Array.isArray(value.withholdingRules) || value.withholdingRules.length > 40) throw new Error('Máximo 40 reglas por propuesta')
  for (const item of value.withholdingRules) {
    const row = record(item)

    keys(row, ['kind', 'direction', 'responsibility', 'establishmentId', 'municipalityCode', 'activityCode', 'rate', 'validFrom', 'validTo', 'source'])
    if (!['INCOME', 'VAT', 'ICA'].includes(String(row.kind)) || !['APPLIED', 'RECEIVED'].includes(String(row.direction)) || !['PENDING', 'AGENT', 'NOT_AGENT'].includes(String(row.responsibility))) throw new Error('Regla de retención inválida')
    for (const key of ['establishmentId', 'municipalityCode', 'activityCode', 'rate', 'validFrom', 'validTo', 'source']) string(row[key])
    if (row.rate !== '' && (!/^\d{1,3}(\.\d{1,6})?$/.test(String(row.rate)) || Number(row.rate) > 100)) throw new Error('La tarifa debe ser un porcentaje de 0 a 100 con máximo seis decimales')
    for (const key of ['validFrom', 'validTo']) {
      if (row[key] && (!/^\d{4}-\d{2}-\d{2}$/.test(String(row[key])) || new Date(String(row[key])+'T12:00:00Z').toISOString().slice(0,10) !== row[key])) throw new Error('Vigencia inválida')
    }
    if (row.validFrom && row.validTo && String(row.validTo) < String(row.validFrom)) throw new Error('Vigencia final anterior a la inicial')
    if (row.kind === 'ICA' && row.responsibility === 'AGENT' && (!row.establishmentId || !/^\d{5}$/.test(String(row.municipalityCode)) || !/^\d{4}$/.test(String(row.activityCode)))) throw new Error('ICA requiere establecimiento, municipio DIVIPOLA y actividad CIIU')
  }
}
