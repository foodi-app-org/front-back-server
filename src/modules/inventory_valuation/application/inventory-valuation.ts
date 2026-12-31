import type { Transaction } from 'sequelize'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
 issue, type LayerState, receive, ValuationError
} from '../domain/valuation'
import { SequelizeCostLayerModel } from '../infrastructure/db/sequelize/models/sequelize-cost-layer.model'

export type UnitType = 'PRODUCT' | 'EXTRA'
export interface UnitRef { unitType: UnitType, unitId: string }
export type CostSource = 'VALUED' | 'PROVISIONAL'

export interface LockedLayer extends LayerState {
  unit: UnitRef
  costSource: CostSource
  version: number
  exists: boolean
}

/**
 * Existencia física con la que se concilia la capa. `null`: la unidad no controla inventario (o ya no está en el
 * catálogo). Su `stock` en 0 no es una salida: apagar el control no mueve mercancía ni la cuenta 1435.
 */
export const physicalStock = (row: { onHand: number, managed: boolean } | undefined): number | null => row?.managed ? row.onHand : null

const toState = (row: Record<string, unknown>, unit: UnitRef): LockedLayer => ({
  unit,
  qtyOnHand: Number(row.qtyOnHand),
  // Una capa agotada sin costo (guardada antes de esta regla) equivale a vacía: no exige apertura.
  valueMinor: row.valueMinor == null ? (Number(row.qtyOnHand) === 0 ? 0n : null) : BigInt(String(row.valueMinor)),
  costSource: (row.costSource as CostSource) ?? 'VALUED',
  version: Number(row.version),
  exists: true
})

/**
 * Valoración del inventario en la transacción del movimiento que valora (regla §43.2: nunca a posteriori).
 * Bloqueo: después del documento de compra y de la fila de stock; antes de los mapeos del diario.
 */
export class InventoryValuation {
  private readonly schema: string

  constructor (private readonly storeId: string, private readonly transaction: Transaction) {
    this.schema = getTenantName(storeId)
  }

  private get layers () { return SequelizeCostLayerModel.schema(this.schema) }

  /**
   * Capa bloqueada de la unidad. Si no existe nace con la existencia actual (`stockBefore`): valor 0 si no hay
   * unidades; sin costo (null) si las hay, hasta su apertura valorada (D-P13). Con `stockBefore` null (unidad sin
   * control de inventario, ver `physicalStock`) la capa se devuelve tal como está, sin conciliar.
   */
  async lock (unit: UnitRef, stockBefore: number | null): Promise<LockedLayer> {
    const row = await this.layers.findOne({
      attributes: ['qtyOnHand', 'valueMinor', 'costSource', 'version'], where: { unitType: unit.unitType, unitId: unit.unitId },
      lock: this.transaction.LOCK.UPDATE, raw: true, transaction: this.transaction
    }) as unknown as Record<string, unknown> | null
    const physical = Math.max(0, stockBefore ?? 0)

    if (row && stockBefore === null) return toState(row, unit)
    if (row) return await this.reconcile(toState(row, unit), physical)
    const qty = physical

    return { unit, qtyOnHand: qty, valueMinor: qty === 0 ? 0n : null, costSource: 'VALUED', version: 0, exists: false }
  }

  /**
   * Movimientos que aún no pasan por la valoración (ventas hasta F11, ajustes manuales hasta F7) desalinean la
   * capa de la existencia física. Salidas no valoradas: se retiran al promedio (el valor sigue a las unidades).
   * Entradas sin costo: el valor pasa a desconocido (null) y se exige apertura valorada; nunca se inventa costo.
   */
  private async reconcile (layer: LockedLayer, physical: number): Promise<LockedLayer> {
    if (layer.qtyOnHand === physical) return layer
    if (physical < layer.qtyOnHand) {
      const { next } = issue(layer, layer.qtyOnHand - physical)

      return await this.save(layer, next, next.qtyOnHand === 0 ? 'VALUED' : layer.costSource)
    }

    return await this.save(layer, { qtyOnHand: physical, valueMinor: null }, layer.costSource)
  }

  private async save (layer: LockedLayer, next: LayerState, costSource: CostSource): Promise<LockedLayer> {
    const values = {
      qtyOnHand: next.qtyOnHand, valueMinor: next.valueMinor === null ? null : String(next.valueMinor),
      costSource, version: layer.version + 1, updatedAt: new Date()
    }

    if (layer.exists) {
      await this.layers.update(values, { where: { unitType: layer.unit.unitType, unitId: layer.unit.unitId }, transaction: this.transaction })
    } else {
      await this.layers.create({ idStore: this.storeId, unitType: layer.unit.unitType, unitId: layer.unit.unitId, ...values }, { transaction: this.transaction })
    }

    return { ...layer, ...next, costSource, version: layer.version + 1, exists: true }
  }

  /** Entrada valorada. `provisional`: costo de recepción sin factura (§45.3). */
  async receive (layer: LockedLayer, qty: number, costMinor: bigint, provisional: boolean): Promise<LockedLayer> {
    const next = receive(layer, qty, costMinor)

    return await this.save(layer, next, provisional || layer.costSource === 'PROVISIONAL' ? 'PROVISIONAL' : 'VALUED')
  }

  /** Salida al promedio; `costMinor` null si la unidad no tiene costo conocido. */
  async issue (layer: LockedLayer, qty: number): Promise<{ layer: LockedLayer, costMinor: bigint | null }> {
    const { next, costMinor } = issue(layer, qty)

    return { layer: await this.save(layer, next, next.qtyOnHand === 0 ? 'VALUED' : layer.costSource), costMinor }
  }

  /** Retira exactamente lo que agregó una entrada (reverso de recepción sin movimientos valorados posteriores). */
  async remove (layer: LockedLayer, qty: number, costMinor: bigint): Promise<LockedLayer> {
    if (layer.valueMinor === null || qty > layer.qtyOnHand || costMinor > layer.valueMinor) {
      throw new ValuationError('VALUATION_INSUFFICIENT', 'No hay existencias valoradas suficientes para revertir')
    }

    return await this.save(layer, { qtyOnHand: layer.qtyOnHand - qty, valueMinor: layer.valueMinor - costMinor }, layer.costSource)
  }

  /** Ajuste de valor sin unidades (factura posterior a la recepción, §45.5). Nunca deja valor negativo. */
  async adjust (layer: LockedLayer, deltaMinor: bigint, costSource: CostSource): Promise<LockedLayer> {
    if (layer.valueMinor === null) throw new ValuationError('VALUATION_OPENING_REQUIRED', 'El producto tiene unidades sin costo: registra primero su inventario inicial valorado')
    const value = layer.valueMinor + deltaMinor

    if (value < 0n) throw new ValuationError('VALUATION_NEGATIVE', 'El ajuste dejaría el inventario con valor negativo')

    return await this.save(layer, { qtyOnHand: layer.qtyOnHand, valueMinor: value }, costSource)
  }

  /** Apertura valorada (D-P13): asigna valor a unidades que no lo tenían. */
  async open (layer: LockedLayer, qty: number, costMinor: bigint): Promise<LockedLayer> {
    if (layer.valueMinor !== null && layer.qtyOnHand > 0) throw new ValuationError('VALUATION_ALREADY_OPEN', 'El producto ya tiene inventario valorado')
    if (!Number.isInteger(qty) || qty < 0 || costMinor < 0n) throw new ValuationError('VALUATION_QTY_INVALID', 'Cantidad o costo inválidos')

    return await this.save(layer, { qtyOnHand: qty, valueMinor: costMinor }, 'VALUED')
  }
}
