import { createHash, randomUUID } from 'node:crypto'

import { formatMinor, minor } from 'exact-cart-totals'
import { postEntry } from '@modules/accounting/application/ledger'
import { inventoryOpeningEntry, inventoryProductionEntry, inventorySurplusEntry } from '@modules/accounting/domain/purchase-posting-rules'
import { SequelizeCashRepository } from '@modules/cash_management/infrastructure/repositories/sequelize-cash.repository'
import { InventoryValuation } from '@modules/inventory_valuation/application/inventory-valuation'
import { averageCost } from '@modules/inventory_valuation/domain/valuation'
import { SequelizeCostLayerModel } from '@modules/inventory_valuation/infrastructure/db/sequelize/models/sequelize-cost-layer.model'
import { toSupplyType } from '@modules/products/domain/supply-type'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import { SequelizeRecipeModel } from '@modules/recipes/infrastructure/recipe.models'
import { SequelizeRecipeRepository } from '@modules/recipes/infrastructure/recipe.repository'
import { bogotaDate } from '@modules/third_parties/domain/third-party'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 INVENTORY_ENTRY_NOTE_MAX, INVENTORY_ENTRY_ORIGINS, INVENTORY_STOCK_MAX, InventoryEntryError, type InventoryEntryOrigin, planInventoryEntry
} from '../../domain/inventory-entry'
import type { InventoryUnitRef } from '../../domain/inventory-reservation'
import { SequelizeInventoryEntryModel } from '../../infrastructure/db/sequelize/models/sequelize-inventory-entry.model'
import { InventoryLots } from '../../infrastructure/lots/inventory-lots'
import { InventoryLedger } from '../../infrastructure/reservations/inventory-ledger'
import { applyValuedMovement, recordValueAdjustment } from '../../infrastructure/valued-movement'

type Row = Record<string, unknown>

export interface RegisterInventoryEntryInput {
  idempotencyKey: string
  unitType?: string | null
  unitId: string
  origin: string
  units: number
  /** Costo por unidad en pesos, máximo dos decimales. */
  unitCost?: string | null
  note?: string | null
}

export interface InventoryEntryActor {
  id: string
  /** Asiento contra patrimonio (360510): mismo permiso que la apertura valorada. */
  canOpen: boolean
  /** Un sobrante corrige el conteo: mismo permiso que el ajuste a la baja. */
  canAdjust: boolean
}

export interface InventoryEntryResult {
  unitType: string
  unitId: string
  origin: string
  units: number
  stock: number
  unitCost: string | null
  value: string | null
  replayed: boolean
}

export interface InventoryEntryContext {
  unitType: string
  unitId: string
  stock: number
  managed: boolean
  /** Costo promedio vigente; null = sin costo conocido o sin existencias. */
  averageCost: string | null
  /** Hay unidades en existencia y no se conoce su costo. */
  uncostedUnits: number
  lastOrigin: string | null
  /** PREPARED | PURCHASED; null = sin indicar (o complemento, que no lo tiene). */
  supplyType: string | null
  /** Plato con receta activa: la venta descuenta sus insumos. */
  hasRecipe: boolean
}

const fail = (code: string, message: string): never => { throw new InventoryEntryError(code, message) }
const big = (value: unknown): bigint => BigInt(String(value))
const money = (value: unknown): string | null => value === null || value === undefined ? null : formatMinor(big(value))
const refOf = (unitType: unknown, unitId: unknown): InventoryUnitRef => ({ unitType: unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(unitId ?? '') })

/** Entradas de inventario sin compra: existencias, costo y asiento en UNA transacción, idempotente por clave. */
export class RegisterInventoryEntryUseCase {
  private readonly schema: string

  constructor (private readonly storeId: string) { this.schema = getTenantName(storeId) }

  private get entries () { return SequelizeInventoryEntryModel.schema(this.schema) }

  async execute (input: RegisterInventoryEntryInput, actor: InventoryEntryActor): Promise<InventoryEntryResult> {
    const key = String(input.idempotencyKey ?? '').trim()

    if (key.length < 8 || key.length > 100) fail('INVENTORY_ENTRY_KEY_INVALID', 'Falta la clave de idempotencia (8 a 100 caracteres)')
    const origin = INVENTORY_ENTRY_ORIGINS.find(value => value === input.origin) ?? fail('INVENTORY_ENTRY_ORIGIN_INVALID', 'Indica de dónde salen las unidades')
    const units = Number(input.units)

    if (!Number.isSafeInteger(units) || units <= 0) fail('INVENTORY_ENTRY_UNITS_INVALID', 'Indica una cantidad entera mayor que cero')
    const note = String(input.note ?? '').trim()

    if (note.length > INVENTORY_ENTRY_NOTE_MAX) fail('INVENTORY_ENTRY_NOTE_TOO_LONG', `El motivo admite máximo ${INVENTORY_ENTRY_NOTE_MAX} caracteres`)
    if (origin === 'COUNT' && note === '') fail('INVENTORY_ENTRY_NOTE_REQUIRED', 'Indica el motivo del sobrante')
    const rawCost = String(input.unitCost ?? '').trim()
    let unitCostMinor: bigint | null = null

    if (rawCost !== '') {
      try { unitCostMinor = minor(rawCost, 'unitCost') } catch { fail('INVENTORY_ENTRY_COST_INVALID', 'Costo inválido (máximo dos decimales)') }
      if (unitCostMinor! < 0n) fail('INVENTORY_ENTRY_COST_INVALID', 'El costo no puede ser negativo')
    }
    if (origin === 'OPENING' && !actor.canOpen) fail('INVENTORY_ENTRY_FORBIDDEN', 'No tienes permiso para registrar inventario inicial con costo')
    if (origin === 'COUNT' && !actor.canAdjust) fail('INVENTORY_ENTRY_FORBIDDEN', 'No tienes permiso para registrar sobrantes de conteo')
    const unit = refOf(input.unitType, input.unitId)
    const hash = createHash('sha256').update(JSON.stringify([unit.unitType, unit.unitId, origin, units, unitCostMinor === null ? null : String(unitCostMinor), note])).digest('hex')

    return await new SequelizeCashRepository(this.storeId).transaction(async (port, transaction) => {
      // Recetas antes que inventario: el mismo orden de bloqueo de la venta.
      if (origin === 'PRODUCTION' && unit.unitType === 'PRODUCT' && (await new SequelizeRecipeRepository(this.storeId).ingredientsOf([unit.unitId], transaction)).length > 0) {
        fail('INVENTORY_ENTRY_HAS_RECIPE', 'Este plato tiene receta: al venderlo se descuentan sus insumos, no necesita unidades preparadas.')
      }
      const ledger = new InventoryLedger(port, this.storeId)

      // El bloqueo va antes de leer la clave: dos envíos simultáneos de la misma entrada se ordenan aquí.
      await ledger.lock([unit])
      const replay = await this.entries.findOne({
        attributes: ['requestHash', 'units', 'stockAfter', 'unitCostMinor', 'valueMinor'], where: { idempotencyKey: key }, raw: true, transaction
      }) as unknown as Row | null

      if (replay) {
        if (replay.requestHash !== hash) fail('INVENTORY_ENTRY_CONFLICT', 'Esta entrada ya se registró con otros datos. Revisa los movimientos del producto antes de repetirla.')

        return { ...unit, origin, units, stock: Number(replay.stockAfter), unitCost: money(replay.unitCostMinor), value: money(replay.valueMinor), replayed: true }
      }
      const row = (await ledger.stock([unit])).get(`${unit.unitType}:${unit.unitId}`) ?? fail('INVENTORY_UNIT_NOT_FOUND', 'El producto no existe')

      if (!row.managed) fail('INVENTORY_UNMANAGED', 'Este producto no controla inventario')
      if (row.onHand + units > INVENTORY_STOCK_MAX) fail('INVENTORY_ENTRY_UNITS_INVALID', 'La cantidad supera el máximo permitido')

      const valuation = new InventoryValuation(this.storeId, transaction)
      const layer = await valuation.lock(unit, row.onHand)
      const plan = planInventoryEntry(origin, units, unitCostMinor, layer)
      const id = randomUUID()
      const source = { type: 'INVENTORY_ENTRY', id }
      const total = plan.valueMinor === null ? null : plan.valueMinor + plan.existingValueMinor

      if (origin === 'OPENING') await valuation.open(layer, layer.qtyOnHand + units, total!)
      else if (plan.valueMinor !== null) await valuation.receive(layer, units, plan.valueMinor, false)
      const { after } = await applyValuedMovement(port, transaction, this.storeId, {
        unit, delta: units, type: 'RESTOCK', meta: { origin, note: note || null, actorId: actor.id }, source,
        unitCostMinor: plan.unitCostMinor, valueDeltaMinor: plan.valueMinor
      })

      if (plan.existingValueMinor > 0n) await recordValueAdjustment(transaction, this.storeId, { unit, valueDeltaMinor: plan.existingValueMinor, meta: { origin }, source })
      if (origin === 'OPENING') await new InventoryLots(this.storeId, transaction).declareCost(unit, plan.unitCostMinor!)
      // Sin costo: la capa sigue a la existencia física y queda pendiente de valorar.
      if (plan.valueMinor === null) await valuation.lock(unit, after)
      await this.entries.create({
        id, idStore: this.storeId, ...unit, origin, units, stockAfter: after,
        unitCostMinor: plan.unitCostMinor === null ? null : String(plan.unitCostMinor), valueMinor: total === null ? null : String(total),
        note: note || null, idempotencyKey: key, requestHash: hash, createdBy: actor.id, createdAt: new Date()
      }, { transaction })
      const draft = total === null ? null : this.draft(origin, { id, costMinor: total, units: origin === 'OPENING' ? after : units, note, actorId: actor.id, name: row.name })

      if (draft) await postEntry(port, this.storeId, draft)

      return { ...unit, origin, units, stock: after, unitCost: money(plan.unitCostMinor), value: money(total), replayed: false }
    })
  }

  private draft (origin: InventoryEntryOrigin, facts: { id: string, costMinor: bigint, units: number, note: string, actorId: string, name: string }) {
    const base = { accountingDate: bogotaDate(), createdBy: facts.actorId }

    if (origin === 'OPENING') return inventoryOpeningEntry({ ...base, openingId: facts.id, valueMinor: facts.costMinor, units: facts.units })
    if (origin === 'COUNT') return inventorySurplusEntry({ ...base, entryId: facts.id, costMinor: facts.costMinor, reason: facts.note })

    return inventoryProductionEntry({ ...base, entryId: facts.id, costMinor: facts.costMinor, units: facts.units, productName: facts.name })
  }

  /** Lo que la pantalla necesita para ofrecer los orígenes posibles. Solo lectura. */
  async context (unitType: string | null | undefined, unitId: string): Promise<InventoryEntryContext | null> {
    const unit = refOf(unitType, unitId)

    return await new SequelizeCashRepository(this.storeId).read(async (port, transaction) => {
      const row = (await new InventoryLedger(port, this.storeId).stock([unit])).get(`${unit.unitType}:${unit.unitId}`)

      if (!row) return null
      const isProduct = unit.unitType === 'PRODUCT'
      const [product, recipe, layer, last] = await Promise.all([
        isProduct ? SequelizeProductModel.schema(this.schema).findOne({ attributes: ['supplyType'], where: { pId: unit.unitId }, raw: true, transaction }) as unknown as Promise<Row | null> : null,
        isProduct ? SequelizeRecipeModel.schema(this.schema).findOne({ attributes: ['id'], where: { productId: unit.unitId, active: true }, raw: true, transaction }) as unknown as Promise<Row | null> : null,
        SequelizeCostLayerModel.schema(this.schema).findOne({ attributes: ['qtyOnHand', 'valueMinor'], where: { ...unit }, raw: true, transaction }) as unknown as Promise<Row | null>,
        this.entries.findOne({ attributes: ['origin'], where: { ...unit }, order: [['createdAt', 'DESC']], raw: true, transaction }) as unknown as Promise<Row | null>
      ])
      const onHand = Math.max(0, row.onHand)
      // Con más existencia que capa hay entradas sin costo aún no reflejadas: el promedio ya no es válido.
      const known = layer !== null && layer.valueMinor !== null && layer.valueMinor !== undefined && Number(layer.qtyOnHand) >= onHand
      const average = known && onHand > 0 ? averageCost({ qtyOnHand: Number(layer.qtyOnHand), valueMinor: big(layer.valueMinor) }) : null

      return {
        ...unit, stock: row.onHand, managed: row.managed, averageCost: average === null ? null : formatMinor(average),
        uncostedUnits: onHand > 0 && average === null ? onHand : 0, lastOrigin: last ? String(last.origin) : null,
        supplyType: toSupplyType(product?.supplyType), hasRecipe: recipe !== null
      }
    })
  }
}
