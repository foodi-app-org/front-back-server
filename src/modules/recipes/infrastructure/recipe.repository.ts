import { randomUUID } from 'node:crypto'

import { formatMinor } from 'exact-cart-totals'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { divHalfUp } from '@modules/inventory_valuation/domain/valuation'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { reservationLines } from '@modules/pending_sales/domain/pending-sale'
import { SequelizeProductModel, StateProduct } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { sequelizeStockHistoryProbe, tableHasColumns } from '@modules/stock/infrastructure/stock-history-source'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'
import { Op, type Transaction } from 'sequelize'

import {
 explodeRecipe, RecipeError, type RecipeLineInput, validateRecipeLines
} from '../domain/recipe'
import { SequelizeRecipeLineModel, SequelizeRecipeModel } from './recipe.models'

type Row = Record<string, unknown>
const managed = (value: unknown): boolean => value === null || value === undefined || [true, 1, '1', 'true'].includes(value as never)

export interface RecipeLineView { ingredientId: string, ingredientName: string, qty: number, unitCost: string | null, cost: string | null }
export interface RecipeView { id: string, productId: string, version: number, createdAt: string, lines: RecipeLineView[], cost: string | null, complete: boolean }
export interface ExplodedIngredient { ingredientId: string, ingredientName: string, qty: number, recipeId: string }

/** Recetas versionadas (F13): guardar crea una versión nueva y desactiva la anterior; nunca se editan versiones. */
export class SequelizeRecipeRepository {
  private readonly schema: string

  constructor (private readonly storeId: string) {
    this.schema = getTenantName(storeId)
  }

  private recipes () { return SequelizeRecipeModel.schema(this.schema) }

  private lines () { return SequelizeRecipeLineModel.schema(this.schema) }

  private products () { return SequelizeProductModel.schema(this.schema) }

  /** Antes de la migración las tablas no existen: la venta sigue sin recetas (consulta al catálogo, nunca una que falle). */
  private async ready (transaction?: Transaction): Promise<boolean> {
    return await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema, transaction), 'product_recipe_lines', ['ingredientId'])
  }

  private async active (productId: string, transaction?: Transaction): Promise<Row | null> {
    return await this.recipes().findOne({ attributes: ['id', 'productId', 'version', 'createdAt'], where: { productId, active: true }, raw: true, transaction }) as unknown as Row | null
  }

  /** Ordena cambios de recetas y su lectura antes de bloquear inventario; SQLite ya serializa escritores. */
  private async lockRecipes (productIds: readonly string[], transaction: Transaction): Promise<void> {
    if (connect().getDialect() !== 'postgres') return
    // Bloqueo transaccional por tenant/plato: no hay equivalente por modelos para una receta aún inexistente.
    for (const productId of [...new Set(productIds)].sort()) {
      await connect().query('SELECT pg_advisory_xact_lock(hashtext(:schema), hashtext(:productId))', { replacements: { schema: this.schema, productId }, transaction })
    }
  }

  /**
   * El plato con receta activa no controla inventario y sus insumos sí (lo que exige `save`). Se comprueba en la
   * transacción que cambia el control, con el mismo candado, antes de bloquear existencias.
   */
  async assertStockSwitch (productId: string, manageStock: boolean, transaction: Transaction): Promise<void> {
    if (!await this.ready(transaction)) return
    await this.lockRecipes([productId], transaction)
    if (manageStock) {
      if (await this.active(productId, transaction)) throw new RecipeError('RECIPE_PRODUCT_MANAGES_STOCK', 'Este plato tiene una receta activa: su venta descuenta los insumos. Quita la receta antes de activar su inventario.')

      return
    }
    const dishes = await this.dishesUsing(productId, transaction)

    if (!dishes.length) return
    throw new RecipeError('RECIPE_INGREDIENT_UNMANAGED', `Este producto es insumo de la receta de ${dishes.map(name => `«${name}»`).join(', ')}. Quítalo de la receta antes de apagar su inventario.`)
  }

  /** Nombres de los platos cuya receta activa usa el producto. Un plato archivado ya no se vende: no cuenta. */
  async dishesUsing (ingredientId: string, transaction: Transaction): Promise<string[]> {
    if (!await this.ready(transaction)) return []
    const uses = await this.lines().findAll({ attributes: ['recipeId'], where: { ingredientId }, raw: true, transaction }) as unknown as Row[]

    if (!uses.length) return []
    const recipes = await this.recipes().findAll({ attributes: ['productId'], where: { id: { [Op.in]: [...new Set(uses.map(row => String(row.recipeId)))] }, active: true }, raw: true, transaction }) as unknown as Row[]

    if (!recipes.length) return []
    const dishes = await this.products().findAll({ attributes: ['pName'], where: { pId: { [Op.in]: recipes.map(row => String(row.productId)) }, pState: { [Op.ne]: StateProduct.ARCHIVED } }, order: [['pName', 'ASC']], raw: true, transaction }) as unknown as Row[]

    return dishes.map(row => String(row.pName))
  }

  /**
   * Platos cuya venta sale por la receta. Uno que controla inventario propio (dato anterior a `assertStockSwitch`)
   * se vende como producto: descontar plato e insumos a la vez dejaría 1435 sin la salida del plato.
   */
  private async withoutOwnStock (productIds: readonly string[], transaction: Transaction): Promise<string[]> {
    const rows = await this.products().findAll({ attributes: ['pId', 'manageStock'], where: { pId: { [Op.in]: [...productIds] } }, raw: true, transaction }) as unknown as Row[]
    const own = new Set(rows.filter(row => managed(row.manageStock)).map(row => String(row.pId)))

    return productIds.filter(id => !own.has(id))
  }

  /** Cuentas de mesa y pedidos en espera ya apartaron insumos con la receta vigente: cambiarla descuadraría lo apartado. */
  private async assertNotServing (productId: string, transaction: Transaction): Promise<void> {
    const probe = sequelizeStockHistoryProbe(connect(), this.schema, transaction)
    const port = new SequelizeCashRepository(this.storeId).bind(transaction)

    if (await tableHasColumns(probe, 'pending_sales', ['snapshot', 'status'])) {
      const orders = await port.query(`SELECT "snapshot" FROM ${port.table('pending_sales')} WHERE "idStore"=:store AND "status" IN ('PENDING','IN_PROGRESS')`, { store: this.storeId })
      const waiting = orders.some(order => {
        // Un pedido ilegible no aparta insumos (misma regla que `recommitWaitlist`).
        try { return reservationLines(String(order.snapshot ?? '')).some(line => line.pId === productId && line.quantity > 0) } catch { return false }
      })

      if (waiting) throw new RecipeError('RECIPE_IN_USE', 'Hay pedidos en espera con este plato. Cóbralos o cancélalos antes de cambiar la receta.')
    }
    if (!await tableHasColumns(probe, 'table_session_items', ['pId', 'sessionId'])) return
    const active = await port.query(`SELECT 1 FROM ${port.table('table_session_items')} i JOIN ${port.table('table_sessions')} s ON s."sessionId"=i."sessionId"
      WHERE i."pId"=:productId AND i."status"='ACTIVE' AND s."status" IN ('OPEN','PAYMENT_PENDING') LIMIT 1`, { productId })

    if (active.length) throw new RecipeError('RECIPE_IN_USE', 'Hay platos de esta receta en cuentas abiertas. Cobra o anula esas líneas antes de cambiar la receta.')
  }

  /** Receta activa del plato con costo estimado al promedio vigente de cada insumo. */
  async get (productId: string): Promise<RecipeView | null> {
    if (!await this.ready()) return null
    const recipe = await this.active(productId)

    if (!recipe) return null
    const lines = await this.lines().findAll({ attributes: ['ingredientId', 'qty'], where: { recipeId: recipe.id }, raw: true }) as unknown as Row[]
    const ids = lines.map(line => String(line.ingredientId))
    const [names, layers] = await Promise.all([
      this.products().findAll({ attributes: ['pId', 'pName'], where: { pId: { [Op.in]: ids } }, raw: true }) as unknown as Promise<Row[]>,
      SequelizeCostLayerModel.schema(this.schema).findAll({ attributes: ['unitId', 'qtyOnHand', 'valueMinor'], where: { unitType: 'PRODUCT', unitId: { [Op.in]: ids } }, raw: true }) as unknown as Promise<Row[]>
    ])
    const nameOf = new Map(names.map(row => [String(row.pId), String(row.pName)]))
    const layerOf = new Map(layers.map(row => [String(row.unitId), row]))
    let total = 0n
    let complete = true
    const view = lines.map(line => {
      const layer = layerOf.get(String(line.ingredientId))
      const onHand = BigInt(Number(layer?.qtyOnHand ?? 0))
      const value = layer?.valueMinor == null ? null : BigInt(String(layer.valueMinor))
      const cost = value !== null && onHand > 0n ? divHalfUp(value * BigInt(Number(line.qty)), onHand) : null

      if (cost === null) complete = false
      else total += cost

      return {
        ingredientId: String(line.ingredientId), ingredientName: nameOf.get(String(line.ingredientId)) ?? 'Insumo eliminado', qty: Number(line.qty),
        unitCost: value !== null && onHand > 0n ? formatMinor(divHalfUp(value, onHand)) : null, cost: cost === null ? null : formatMinor(cost)
      }
    })

    return { id: String(recipe.id), productId, version: Number(recipe.version), createdAt: new Date(String(recipe.createdAt)).toISOString(), lines: view, cost: complete ? formatMinor(total) : null, complete }
  }

  private assertVersion (active: Row | null, expected: number | null | undefined): void {
    const current = Number(active?.version ?? 0)

    if (expected === null || expected === undefined || Number(expected) === current) return
    throw new RecipeError('RECIPE_CHANGED', current === 0
      ? 'Otra persona quitó esta receta mientras la editabas. No se guardó nada: revisa el plato y vuelve a hacer tus cambios.'
      : `Otra persona cambió esta receta mientras la editabas: ahora va en la versión ${current}. No se guardó nada: revísala y vuelve a hacer tus cambios.`)
  }

  private async sameLines (recipeId: unknown, lines: readonly RecipeLineInput[], transaction: Transaction): Promise<boolean> {
    const saved = await this.lines().findAll({ attributes: ['ingredientId', 'qty'], where: { recipeId }, raw: true, transaction }) as unknown as Row[]
    const qtyOf = new Map(saved.map(row => [String(row.ingredientId), Number(row.qty)]))

    return saved.length === lines.length && lines.every(line => qtyOf.get(String(line.ingredientId)) === line.qty)
  }

  /** Nueva versión. El plato no controla stock (evita el doble descuento); los insumos sí. */
  async save (productId: string, input: readonly RecipeLineInput[], actorId: string, expectedVersion?: number | null): Promise<RecipeView> {
    const lines = validateRecipeLines(productId, input)

    await new SequelizeCashRepository(this.storeId).transaction(async (_port, transaction) => {
      // También los insumos: que nadie apague su inventario mientras entran a la receta.
      await this.lockRecipes([productId, ...lines.map(line => line.ingredientId)], transaction)
      const active = await this.active(productId, transaction)

      // Repetir el mismo guardado deja la misma versión.
      if (active && await this.sameLines(active.id, lines, transaction)) return
      this.assertVersion(active, expectedVersion)
      await this.assertNotServing(productId, transaction)
      const plate = await this.products().findOne({ attributes: ['pId', 'manageStock'], where: { pId: productId }, raw: true, transaction }) as unknown as Row | null

      if (!plate) throw new RecipeError('RECIPE_PRODUCT_NOT_FOUND', 'El plato no existe')
      if (managed(plate.manageStock)) throw new RecipeError('RECIPE_PRODUCT_MANAGES_STOCK', 'Desactiva el control de inventario del plato: con receta se descuentan sus insumos')
      const ingredients = await this.products().findAll({ attributes: ['pId', 'pName', 'pState', 'manageStock'], where: { pId: { [Op.in]: lines.map(line => line.ingredientId) } }, raw: true, transaction }) as unknown as Row[]

      if (ingredients.length !== lines.length) throw new RecipeError('RECIPE_INGREDIENT_NOT_FOUND', 'Algún insumo no existe')
      const inactive = ingredients.filter(row => Number(row.pState) !== StateProduct.ACTIVE)

      if (inactive.length) throw new RecipeError('RECIPE_INGREDIENT_INACTIVE', `${inactive.map(row => `«${String(row.pName)}»`).join(', ')}: ${inactive.length === 1 ? 'el producto está eliminado. Restáuralo o quítalo' : 'los productos están eliminados. Restáuralos o quítalos'} de la receta.`)
      if (ingredients.some(row => !managed(row.manageStock))) throw new RecipeError('RECIPE_INGREDIENT_UNMANAGED', 'Los insumos deben controlar inventario')
      const last = await this.recipes().max('version', { where: { productId }, transaction }) as number | null

      await this.recipes().update({ active: false }, { where: { productId, active: true }, transaction })
      const id = randomUUID()

      await this.recipes().create({ id, idStore: this.storeId, productId, version: Number(last ?? 0) + 1, active: true, createdBy: actorId, createdAt: new Date() }, { transaction })
      await this.lines().bulkCreate(lines.map(line => ({ id: randomUUID(), recipeId: id, ingredientId: line.ingredientId, qty: line.qty })), { transaction })
    })

    return await this.get(productId) as RecipeView
  }

  /** Quita la receta (la versión queda inactiva para trazabilidad). */
  async remove (productId: string, expectedVersion?: number | null): Promise<boolean> {
    return await new SequelizeCashRepository(this.storeId).transaction(async (_port, transaction) => {
      await this.lockRecipes([productId], transaction)
      const active = await this.active(productId, transaction)

      if (!active) return false
      this.assertVersion(active, expectedVersion)
      await this.assertNotServing(productId, transaction)
      const [count] = await this.recipes().update({ active: false }, { where: { productId, active: true }, transaction })

      return count > 0
    })
  }

  /** Explosión en la transacción de la venta: null = el plato no tiene receta. */
  async explode (productId: string, quantity: number, transaction: Transaction): Promise<ExplodedIngredient[] | null> {
    if (!await this.ready(transaction)) return null
    await this.lockRecipes([productId], transaction)
    const recipe = await this.active(productId, transaction)

    if (!recipe || !(await this.withoutOwnStock([productId], transaction)).length) return null
    const lines = await this.lines().findAll({ attributes: ['ingredientId', 'qty'], where: { recipeId: recipe.id }, raw: true, transaction }) as unknown as Row[]
    const names = await this.products().findAll({ attributes: ['pId', 'pName'], where: { pId: { [Op.in]: lines.map(line => String(line.ingredientId)) } }, raw: true, transaction }) as unknown as Row[]
    const nameOf = new Map(names.map(row => [String(row.pId), String(row.pName)]))

    return explodeRecipe(lines.map(line => ({ ingredientId: String(line.ingredientId), qty: Number(line.qty) })), quantity)
      .map(line => ({ ...line, ingredientName: nameOf.get(line.ingredientId) ?? 'Insumo', recipeId: String(recipe.id) }))
  }

  /** Insumos de todas las recetas activas de los platos (para bloquearlos en orden antes de descontar). */
  async ingredientsOf (productIds: readonly string[], transaction: Transaction): Promise<string[]> {
    if (!productIds.length || !await this.ready(transaction)) return []
    await this.lockRecipes(productIds, transaction)
    const recipes = await this.recipes().findAll({ attributes: ['id'], where: { productId: { [Op.in]: await this.withoutOwnStock(productIds, transaction) }, active: true }, raw: true, transaction }) as unknown as Row[]

    if (!recipes.length) return []
    const lines = await this.lines().findAll({ attributes: ['ingredientId'], where: { recipeId: { [Op.in]: recipes.map(row => String(row.id)) } }, raw: true, transaction }) as unknown as Row[]

    return [...new Set(lines.map(line => String(line.ingredientId)))].sort()
  }
}
