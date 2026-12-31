import { validateSelectionCount } from '@modules/product_optional_extra/domain/entities/product-optional-extra.entity'

/** Regla de una lista de adicionales tal como está en el catálogo. */
export interface OptionalRule {
  opExPid: string
  code: string
  name: string
  min: number
  max: number
}

interface SelectedGroup {
  opExPid?: unknown
  code?: unknown
  ExtProductFoodsSubOptionalAll?: Array<{ check?: unknown } | null> | null
}

const countSelected = (rule: OptionalRule, groups: readonly SelectedGroup[]): number =>
  groups
    .filter(group => String(group?.opExPid ?? '') === rule.opExPid || String(group?.code ?? '') === rule.code)
    .reduce((total, group) => total + (group.ExtProductFoodsSubOptionalAll ?? [])
      .filter(sub => sub != null && sub.check !== false).length, 0)

/**
 * Verifica la selección de cada lista del producto contra el catálogo.
 *
 * Venta POS (`registerSalesStore`): el máximo SIEMPRE se valida (no se cobra
 * ni se prepara de más); el mínimo es flexible porque el cajero decide
 * ("sin salsa"). Canales donde el cliente elige solo pueden exigirlo con
 * `enforceMinimum: true`.
 * @param rules Reglas del catálogo (no vienen del cliente).
 * @param selected Grupos con las opciones elegidas.
 * @param options Opciones de validación.
 * @param options.enforceMinimum Si el mínimo bloquea (por defecto false).
 * @returns Primer mensaje de error o null.
 */
export const findOptionalSelectionError = (
  rules: readonly OptionalRule[],
  selected: readonly SelectedGroup[] | null | undefined,
  { enforceMinimum = false }: { enforceMinimum?: boolean } = {}
): string | null => {
  const groups = Array.isArray(selected) ? selected : []

  for (const rule of rules) {
    const effective = enforceMinimum ? rule : { ...rule, min: 0 }
    const error = validateSelectionCount(rule.name, countSelected(rule, groups), effective)

    if (error) return error
  }

  return null
}
