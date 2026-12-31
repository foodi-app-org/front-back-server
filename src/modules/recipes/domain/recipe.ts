/** Recetas versionadas (roadmap 07 F13, R7.05). Cantidades enteras en la unidad del insumo (g, ml, unidad): R5.06 (b). */
export class RecipeError extends Error {
  constructor (readonly code: string, message: string) {
    super(message)
    this.name = 'RecipeError'
  }
}

export const MAX_RECIPE_LINES = 50
export const MAX_RECIPE_QTY = 1_000_000

export interface RecipeLineInput { ingredientId: string, qty: number }

/** Normaliza las líneas: ids únicos, cantidades enteras positivas, sin el propio plato. */
export function validateRecipeLines (productId: string, lines: readonly RecipeLineInput[]): RecipeLineInput[] {
  if (!Array.isArray(lines) || lines.length === 0) throw new RecipeError('RECIPE_EMPTY', 'La receta necesita al menos un insumo')
  if (lines.length > MAX_RECIPE_LINES) throw new RecipeError('RECIPE_TOO_LONG', `Máximo ${MAX_RECIPE_LINES} insumos por receta`)
  const seen = new Set<string>()

  return lines.map(line => {
    const ingredientId = String(line.ingredientId ?? '').trim()
    const qty = Number(line.qty)

    if (!ingredientId) throw new RecipeError('RECIPE_INGREDIENT_REQUIRED', 'Selecciona el insumo')
    if (ingredientId === productId) throw new RecipeError('RECIPE_SELF_REFERENCE', 'Un plato no puede ser insumo de sí mismo')
    if (seen.has(ingredientId)) throw new RecipeError('RECIPE_DUPLICATE_INGREDIENT', 'Un insumo aparece dos veces en la receta')
    if (!Number.isSafeInteger(qty) || qty <= 0 || qty > MAX_RECIPE_QTY) throw new RecipeError('RECIPE_INVALID_QTY', 'La cantidad debe ser un entero positivo (usa gramos o mililitros)')
    seen.add(ingredientId)

    return { ingredientId, qty }
  })
}

/** Explosión: cantidad de cada insumo para `quantity` platos (orden por id para bloquear siempre igual). */
export function explodeRecipe (lines: readonly RecipeLineInput[], quantity: number): RecipeLineInput[] {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return []

  return [...lines].sort((a, b) => a.ingredientId.localeCompare(b.ingredientId)).map(line => {
    const qty = line.qty * quantity

    if (!Number.isSafeInteger(qty)) throw new RecipeError('RECIPE_INVALID_QTY', 'Cantidad fuera de rango')

    return { ingredientId: line.ingredientId, qty }
  })
}
