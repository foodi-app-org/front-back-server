import { recipeColumns, recipeLineColumns } from '@modules/recipes/infrastructure/recipe.models'
import type { QueryInterface } from 'sequelize'

import { costLayerColumns, saleCostLineColumns } from './models/sequelize-cost-layer.model'

/** DDL de la valoración por tenant (roadmap 07 F4/F7). La migración que delega aquí se crea con el backend detenido. */
export async function createInventoryValuationTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.createTable({ tableName: 'inventory_cost_layers', schema: schemaName }, costLayerColumns)
  const costLines = { tableName: 'sale_cost_lines', schema: schemaName }

  await qi.createTable(costLines, saleCostLineColumns)
  await qi.addIndex(costLines, ['saleRef', 'kind'], { name: `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_scl_sale` })
  await qi.addIndex(costLines, ['saleId', 'unitType', 'unitId'], { name: `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_scl_sale_unit` })
  // F13: recetas versionadas (una versión por (plato, número)).
  const recipes = { tableName: 'product_recipes', schema: schemaName }

  await qi.createTable(recipes, recipeColumns)
  await qi.addIndex(recipes, ['productId', 'version'], { unique: true, name: `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_recipe_version` })
  const recipeLines = { tableName: 'product_recipe_lines', schema: schemaName }

  await qi.createTable(recipeLines, recipeLineColumns)
  await qi.addIndex(recipeLines, ['recipeId'], { name: `${schemaName.replace(/[^a-zA-Z0-9]/g, '_')}_recipe_lines` })
}

export async function dropInventoryValuationTables (qi: QueryInterface, schemaName: string): Promise<void> {
  if (schemaName === 'public') return
  await qi.dropTable({ tableName: 'product_recipe_lines', schema: schemaName })
  await qi.dropTable({ tableName: 'product_recipes', schema: schemaName })
  await qi.dropTable({ tableName: 'sale_cost_lines', schema: schemaName })
  await qi.dropTable({ tableName: 'inventory_cost_layers', schema: schemaName })
}
