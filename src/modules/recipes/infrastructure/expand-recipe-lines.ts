import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import type { Transaction } from 'sequelize'

/**
 * Líneas de un pedido con los platos de receta cambiados por sus insumos (lo que la venta descuenta). Los complementos
 * viajan con el primer insumo. Bloquea las recetas; se llama antes de bloquear existencias.
 */
export async function expandRecipeLines<T extends { pId: string, quantity: number, extras: ReadonlyArray<{ exPid: string, quantity: number }> }> (storeId: string, tx: TransactionPort, lines: readonly T[]): Promise<T[]> {
  if (!tx.transaction) return [...lines]
  // Carga diferida: los puertos simulados de las pruebas no necesitan modelos Sequelize.
  const { SequelizeRecipeRepository } = require('./recipe.repository') as typeof import('./recipe.repository')
  const recipes = new SequelizeRecipeRepository(storeId)
  const transaction = tx.transaction as Transaction

  await recipes.ingredientsOf(lines.map(line => line.pId), transaction)
  const expanded: T[] = []

  for (const line of lines) {
    const ingredients = await recipes.explode(line.pId, line.quantity, transaction)

    if (!ingredients) { expanded.push(line); continue }
    for (const [index, ingredient] of ingredients.entries()) {
      // El origen elegido es del producto de la línea, no de sus insumos.
      expanded.push({ ...line, stockOrigin: null, pId: ingredient.ingredientId, quantity: ingredient.qty, extras: index === 0 ? line.extras : [] })
    }
  }

  return expanded
}
