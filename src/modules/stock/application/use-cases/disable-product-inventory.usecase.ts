import { randomUUID } from 'node:crypto'

import { insert } from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'

import { type InventoryUnitRef, unitKey } from '../../domain/inventory-reservation'
import { InventoryLedger } from '../../infrastructure/reservations/inventory-ledger'

export class DisableProductError extends Error {
  constructor (readonly code: string, message: string, readonly details: Record<string, unknown> | null = null) {
    super(message)
    this.name = 'DisableProductError'
  }
}

/** KEEP: el stock queda intacto (se recupera al restaurar). WRITE_OFF: se da de baja con movimientos ADJUST en el kardex. */
export type DisableInventoryMode = 'KEEP' | 'WRITE_OFF'

export interface DisableProductInput {
  pId: string
  inventory?: string | null
  reason?: string | null
}

export interface DisableImpactUnit extends InventoryUnitRef {
  name: string
  stock: number
  reserved: number
}

export interface DisableProductImpact {
  pId: string
  name: string
  /** pState actual: 1 activo, 0 desactivado, -1 archivado. */
  state: number
  units: DisableImpactUnit[]
  totalUnits: number
  totalReserved: number
}

export interface DisableProductResult {
  pId: string
  stateChanged: boolean
  mode: DisableInventoryMode
  /** Unidades realmente dadas de baja (solo WRITE_OFF; lo comprometido se conserva). */
  writtenOff: Array<InventoryUnitRef & { name: string, units: number }>
  /** Unidades que se conservan por estar comprometidas en cuentas/pedidos (WRITE_OFF). */
  committedUnits: number
  /** Unidades que conservan su stock (KEEP). */
  keptUnits: number
  /** Unidades cuyo estado de disponibilidad cambió (para avisar en tiempo real). */
  affected: InventoryUnitRef[]
}

type Row = Record<string, unknown>

const PRODUCTS = 'product_models'
const EXTRAS = 'products_extras'
const ACTIVE = 1
const DISABLED = 0
const MAX_LOCK_PASSES = 3

const managed = (value: unknown): boolean => value === null || value === undefined ? true : value === true || Number(value) === 1

/**
 * Estado del producto, sus unidades con control de inventario (el producto y sus extras ACTIVOS) y lo
 * comprometido en mesas abiertas / lista de espera. Lee dentro de la transacción del llamador.
 */
const loadImpact = async (tx: TransactionPort, storeId: string, pId: string): Promise<DisableProductImpact> => {
  const [product] = await tx.query<Row>(`SELECT "pId","pName","pState","stock","manageStock" FROM ${tx.table(PRODUCTS)} WHERE "pId"=:pId`, { pId })
  if (!product) throw new DisableProductError('PRODUCT_NOT_FOUND', 'El producto no existe')
  const extras = await tx.query<Row>(
    `SELECT "exPid","extraName","stock","manageStock" FROM ${tx.table(EXTRAS)} WHERE "pId"=:pId AND "exState"=:active`, { pId, active: ACTIVE })

  const base: Array<InventoryUnitRef & { name: string, stock: number }> = [
    ...(managed(product.manageStock)
      ? [{ unitType: 'PRODUCT' as const, unitId: String(product.pId), name: String(product.pName ?? product.pId), stock: Number(product.stock ?? 0) }]
      : []),
    ...extras.filter(extra => managed(extra.manageStock))
      .map(extra => ({ unitType: 'EXTRA' as const, unitId: String(extra.exPid), name: String(extra.extraName ?? extra.exPid), stock: Number(extra.stock ?? 0) }))
  ]
  const reserved = await new InventoryLedger(tx, storeId).reserved(base)
  const units = base.map(unit => ({ ...unit, reserved: reserved.get(unitKey(unit)) ?? 0 }))

  return {
    pId: String(product.pId),
    name: String(product.pName ?? product.pId),
    state: Number(product.pState ?? ACTIVE),
    units,
    totalUnits: units.reduce((sum, unit) => sum + Math.max(0, unit.stock), 0),
    totalReserved: units.reduce((sum, unit) => sum + unit.reserved, 0)
  }
}

/**
 * Desactiva un producto cuidando su inventario y el de sus extras (opcionales y sub-opciones no tienen stock).
 * - Todo en UNA transacción con las unidades bloqueadas: estado, bajas de inventario y evento de disponibilidad
 *   se confirman o se revierten juntos.
 * - Con comprometidos activos (mesas abiertas o pedidos en espera) se exige `inventory.approve`; las cuentas
 *   abiertas NO se podrán cobrar mientras el producto siga desactivado (TABLE_SESSION_PRODUCT_INACTIVE, falla antes
 *   de cobrar): hay que reactivarlo o anular la línea de la cuenta.
 * - KEEP deja el stock y el kardex intactos (restaurar devuelve todo). WRITE_OFF da de baja lo NO comprometido de
 *   producto y extras con un ADJUST por unidad (motivo obligatorio, quién, antes/después): el stock nunca queda por
 *   debajo de lo reservado, así la cuenta reservada se puede cobrar al restaurar; el kardex sigue cuadrando con `stock`.
 * - Producto archivado (pState -1): `execute` lo rechaza (PRODUCT_ARCHIVED); `impact` solo informa `state: -1`.
 * - Idempotente: repetir no cambia nada que ya esté hecho (solo se ajustan unidades con stock > 0).
 */
export class DisableProductInventoryUseCase {
  constructor (private readonly storeId: string, private readonly repository: CashRepository) {}

  /** Vista previa para el diálogo de confirmación: no modifica nada. No lanza con archivados: devuelve `state: -1`. */
  async impact (pId: string): Promise<DisableProductImpact> {
    const id = String(pId ?? '').trim()
    if (id === '') throw new DisableProductError('PRODUCT_REQUIRED', 'El identificador del producto es requerido')
    const read = (this.repository.read ? this.repository.read.bind(this.repository) : this.repository.transaction.bind(this.repository))

    return read(tx => loadImpact(tx, this.storeId, id))
  }

  async execute (input: DisableProductInput, actor: { id: string, canApprove: boolean }): Promise<DisableProductResult> {
    const pId = String(input?.pId ?? '').trim()
    if (pId === '') throw new DisableProductError('PRODUCT_REQUIRED', 'El identificador del producto es requerido')
    const mode: DisableInventoryMode = input.inventory === 'WRITE_OFF' ? 'WRITE_OFF' : 'KEEP'
    if (input.inventory != null && input.inventory !== 'KEEP' && input.inventory !== 'WRITE_OFF') {
      throw new DisableProductError('INVENTORY_MODE_INVALID', 'El tratamiento del inventario debe ser KEEP o WRITE_OFF')
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
    if (mode === 'WRITE_OFF' && reason === '') {
      throw new DisableProductError('INVENTORY_REASON_REQUIRED', 'Indica el motivo de la baja de inventario (merma, daño, devolución al proveedor…)')
    }
    if (mode === 'WRITE_OFF' && reason.length > 500) {
      throw new DisableProductError('INVENTORY_REASON_TOO_LONG', 'El motivo de la baja de inventario no puede superar 500 caracteres')
    }

    return this.repository.transaction(async tx => {
      const ledger = new InventoryLedger(tx, this.storeId)
      // 1) Bloquea el producto y sus extras ANTES de leer (orden determinista) y relee; si la relectura trae
      //    unidades nuevas (extra creado/reactivado, manageStock activado), las bloquea y relee hasta estabilizar.
      let impact = await loadImpact(tx, this.storeId, pId)
      const locked = new Set<string>()
      let stable = false
      for (let attempt = 0; attempt < MAX_LOCK_PASSES && !stable; attempt++) {
        const pending = [{ unitType: 'PRODUCT' as const, unitId: pId }, ...impact.units.filter(unit => unit.unitType === 'EXTRA')]
          .filter(unit => !locked.has(unitKey(unit)))
        await ledger.lock(pending)
        pending.forEach(unit => locked.add(unitKey(unit)))
        impact = await loadImpact(tx, this.storeId, pId)
        stable = impact.units.every(unit => locked.has(unitKey(unit)))
      }
      if (!stable) throw new DisableProductError('PRODUCT_UNITS_UNSTABLE', 'Los extras del producto cambiaron mientras se desactivaba. Intenta de nuevo.')

      if (impact.state !== ACTIVE && impact.state !== DISABLED) {
        throw new DisableProductError('PRODUCT_ARCHIVED', 'El producto está archivado: no se puede desactivar ni dar de baja su inventario.')
      }

      if (impact.totalReserved > 0 && !actor.canApprove) {
        throw new DisableProductError('PRODUCT_HAS_COMMITMENTS',
          `Hay ${impact.totalReserved} unidades comprometidas en mesas abiertas o pedidos en espera. Se necesita autorización para desactivar este producto. Esas cuentas no se podrán cobrar hasta reactivar el producto o anular la línea.`,
          { reserved: impact.totalReserved, units: impact.units.filter(unit => unit.reserved > 0).map(unit => ({ unitType: unit.unitType, unitId: unit.unitId, name: unit.name, reserved: unit.reserved })) })
      }

      const at = new Date().toISOString()
      const writtenOff: DisableProductResult['writtenOff'] = []
      if (mode === 'WRITE_OFF') {
        for (const unit of impact.units.filter(candidate => candidate.stock > 0)) {
          // Lo comprometido se conserva: el stock nunca baja de lo reservado (la cuenta reservada se podrá cobrar al restaurar).
          const target = Math.min(unit.stock, Math.max(0, unit.reserved))
          const units = unit.stock - target
          if (units <= 0) continue
          const table = unit.unitType === 'PRODUCT' ? PRODUCTS : EXTRAS
          const pk = unit.unitType === 'PRODUCT' ? 'pId' : 'exPid'
          await tx.exec(`UPDATE ${tx.table(table)} SET "stock"=:target,"previousStock"=:previous WHERE "${pk}"=:id AND "stock"=:previous`,
            { target, previous: unit.stock, id: unit.unitId })
          // exec no informa filas afectadas: el guard `stock=:previous` se verifica releyendo.
          const [after] = await tx.query<Row>(`SELECT "stock" FROM ${tx.table(table)} WHERE "${pk}"=:id`, { id: unit.unitId })
          if (Number(after?.stock) !== target) throw new DisableProductError('PRODUCT_STOCK_CHANGED', 'El inventario cambió mientras se desactivaba. Intenta de nuevo.')
          await insert(tx, 'stock_history', {
            id: randomUUID(), pId: unit.unitId, delta: -units, type: 'ADJUST',
            meta: JSON.stringify({
              reason: `Producto desactivado: ${reason}`, previous: unit.stock, target, reserved: unit.reserved, actorId: actor.id,
              approved: unit.reserved > 0, shortage: 0, unitType: unit.unitType, source: 'product-disabled', ownerPId: pId
            }),
            createdAt: at, updatedAt: at
          })
          writtenOff.push({ unitType: unit.unitType, unitId: unit.unitId, name: unit.name, units })
        }
      }

      // 3) El estado: solo si estaba activo (idempotente; no reabre ni archiva).
      let stateChanged = false
      if (impact.state === ACTIVE) {
        await tx.exec(`UPDATE ${tx.table(PRODUCTS)} SET "pState"=:disabled,"updatedAt"=:at WHERE "pId"=:pId AND "pState"=:active`,
          { disabled: DISABLED, active: ACTIVE, at, pId })
        stateChanged = true
      }

      // 4) Disponibilidad (outbox, se publica tras el commit) del producto y de cada extra.
      const affected: InventoryUnitRef[] = [{ unitType: 'PRODUCT', unitId: pId }, ...impact.units.filter(unit => unit.unitType === 'EXTRA').map(({ unitType, unitId }) => ({ unitType, unitId }))]
      await ledger.enqueue(affected)

      return {
        pId, stateChanged, mode, writtenOff, affected,
        committedUnits: mode === 'WRITE_OFF' ? impact.units.reduce((sum, unit) => sum + Math.min(Math.max(0, unit.stock), unit.reserved), 0) : 0,
        keptUnits: mode === 'KEEP' ? impact.totalUnits : 0
      }
    })
  }
}
