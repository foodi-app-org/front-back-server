import { randomUUID } from 'node:crypto'

import { insert } from '@modules/cash_management/application/use-cases/cash-operations'
import type { CashRepository, TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { bogotaDate } from '@modules/third_parties/domain/third-party'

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
  /** Estado que vio quien confirma. Si otra persona lo cambió se rechaza: una baja no puede volver a desactivar lo restaurado. */
  expectedState?: number | null
}

export interface DisableImpactUnit extends InventoryUnitRef {
  name: string
  stock: number
  reserved: number
  /** Parte de `reserved` apartada por daño o vencimiento: ninguna cuenta la espera. */
  blocked: number
}

export interface DisableProductImpact {
  pId: string
  name: string
  /** pState actual: 1 activo, 0 desactivado, -1 archivado. */
  state: number
  units: DisableImpactUnit[]
  totalUnits: number
  totalReserved: number
  /** Parte de `totalReserved` apartada por daño o vencimiento. */
  totalBlocked: number
  /** Platos cuya receta activa usa este producto: se siguen vendiendo y descontándolo. */
  recipeDishes: string[]
  /** Cuentas de mesa abiertas y pedidos en espera que llevan el producto, controle inventario o no. */
  openTabs: number
  openOrders: number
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
  const ledger = new InventoryLedger(tx, storeId)
  const [reserved, blocked] = [await ledger.reserved(base), await ledger.blocked(base)]
  // Solo avisa. Carga diferida: los puertos simulados de las pruebas no necesitan modelos Sequelize.
  const recipeDishes = tx.transaction
    ? await new (require('@modules/recipes/infrastructure/recipe.repository') as typeof import('@modules/recipes/infrastructure/recipe.repository')).SequelizeRecipeRepository(storeId).dishesUsing(String(product.pId), tx.transaction as never)
    : []
  const open = tx.transaction
    ? await (require('@modules/product_extra/infrastructure/open-accounts-with-extra') as typeof import('@modules/product_extra/infrastructure/open-accounts-with-extra')).openAccountsWithProduct(tx, storeId, String(product.pId))
    : { tabs: 0, orders: 0 }
  const units = base.map(unit => ({ ...unit, reserved: reserved.get(unitKey(unit)) ?? 0, blocked: blocked.get(unitKey(unit)) ?? 0 }))

  return {
    pId: String(product.pId),
    name: String(product.pName ?? product.pId),
    state: Number(product.pState ?? ACTIVE),
    units,
    totalUnits: units.reduce((sum, unit) => sum + Math.max(0, unit.stock), 0),
    totalReserved: units.reduce((sum, unit) => sum + unit.reserved, 0),
    totalBlocked: units.reduce((sum, unit) => sum + unit.blocked, 0),
    recipeDishes,
    openTabs: open.tabs,
    openOrders: open.orders
  }
}

/**
 * Regla única para sacar un producto del catálogo, la use quien la use (desactivar con inventario, cambiar el estado,
 * editar o alternar): bloquea el producto y sus extras y exige `inventory.approve` si una cuenta abierta o un
 * pedido en espera lo lleva, tenga o no unidades comprometidas (un plato con receta no las tiene). Corre dentro de la transacción que cambia el estado.
 */
export const lockDisableImpact = async (
  tx: TransactionPort, storeId: string, pId: string, actor: { canApprove: boolean }, options: { allowArchived?: boolean } = {}
): Promise<DisableProductImpact> => {
  const ledger = new InventoryLedger(tx, storeId)
  // Bloquea ANTES de leer (orden determinista) y relee; si la relectura trae unidades nuevas (extra creado o
  // reactivado, manageStock activado), las bloquea y relee hasta estabilizar.
  let impact = await loadImpact(tx, storeId, pId)
  const locked = new Set<string>()
  let stable = false

  for (let attempt = 0; attempt < MAX_LOCK_PASSES && !stable; attempt++) {
    const pending = [{ unitType: 'PRODUCT' as const, unitId: pId }, ...impact.units.filter(unit => unit.unitType === 'EXTRA')]
      .filter(unit => !locked.has(unitKey(unit)))

    await ledger.lock(pending)
    pending.forEach(unit => locked.add(unitKey(unit)))
    impact = await loadImpact(tx, storeId, pId)
    stable = impact.units.every(unit => locked.has(unitKey(unit)))
  }
  if (!stable) throw new DisableProductError('PRODUCT_UNITS_UNSTABLE', 'Los extras del producto cambiaron mientras se desactivaba. Intenta de nuevo.')

  if (!options.allowArchived && impact.state !== ACTIVE && impact.state !== DISABLED) {
    throw new DisableProductError('PRODUCT_ARCHIVED', 'El producto está archivado: no se puede desactivar ni dar de baja su inventario.')
  }

  const accounts = impact.totalReserved - impact.totalBlocked

  if (accounts > 0 && !actor.canApprove) {
    throw new DisableProductError('PRODUCT_HAS_COMMITMENTS',
      `Hay ${accounts} unidades comprometidas en mesas abiertas o pedidos en espera. Se necesita autorización para desactivar este producto. Esas cuentas no se podrán cobrar hasta reactivar el producto o anular la línea.${impact.totalBlocked > 0 ? ` Además hay ${impact.totalBlocked} apartadas por daño o vencimiento.` : ''}`,
      { reserved: impact.totalReserved, blocked: impact.totalBlocked, units: impact.units.filter(unit => unit.reserved > 0).map(unit => ({ unitType: unit.unitType, unitId: unit.unitId, name: unit.name, reserved: unit.reserved, blocked: unit.blocked })) })
  }

  if (impact.openTabs + impact.openOrders > 0 && !actor.canApprove) {
    const { openAccountsText } = require('@modules/product_extra/infrastructure/open-accounts-with-extra') as typeof import('@modules/product_extra/infrastructure/open-accounts-with-extra')

    throw new DisableProductError('PRODUCT_HAS_COMMITMENTS',
      `«${impact.name}» está en ${openAccountsText({ tabs: impact.openTabs, orders: impact.openOrders })}. Se necesita autorización para desactivarlo. Esas cuentas no se podrán cobrar hasta reactivar el producto o anular la línea.`,
      { openTabs: impact.openTabs, openOrders: impact.openOrders })
  }

  return impact
}

/**
 * Desactiva un producto cuidando su inventario y el de sus extras (opcionales y sub-opciones no tienen stock).
 * - Todo en UNA transacción con las unidades bloqueadas: estado, bajas de inventario y evento de disponibilidad
 *   se confirman o se revierten juntos.
 * - Con comprometidos activos (mesas abiertas o pedidos en espera; lo apartado por daño no cuenta) se exige `inventory.approve`; las cuentas
 *   abiertas NO se podrán cobrar mientras el producto siga desactivado (TABLE_SESSION_PRODUCT_INACTIVE, falla antes
 *   de cobrar): hay que reactivarlo o anular la línea de la cuenta.
 * - KEEP deja el stock y el kardex intactos (restaurar devuelve todo). WRITE_OFF da de baja lo NO comprometido en cuentas de
 *   producto y extras (también lo apartado por daño o vencimiento) con un ADJUST por unidad (motivo obligatorio, quién,
 *   antes/después): el stock nunca queda por debajo de lo que esperan las cuentas, así la cuenta reservada se puede cobrar al restaurar; el kardex sigue cuadrando con `stock`
 *   y la pérdida se asienta al costo promedio de cada unidad.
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
      throw new DisableProductError('INVENTORY_REASON_REQUIRED', 'Indica el motivo de la baja de inventario (merma, daño, vencimiento…). Lo devuelto al proveedor va con su nota crédito, no como baja')
    }
    if (mode === 'WRITE_OFF' && reason.length > 500) {
      throw new DisableProductError('INVENTORY_REASON_TOO_LONG', 'El motivo de la baja de inventario no puede superar 500 caracteres')
    }

    return this.repository.transaction(async tx => {
      const ledger = new InventoryLedger(tx, this.storeId)
      const impact = await lockDisableImpact(tx, this.storeId, pId, actor)

      if (input.expectedState != null && Number(input.expectedState) !== impact.state) {
        throw new DisableProductError('PRODUCT_STATE_CHANGED', 'Otra persona cambió el estado de este producto. Actualiza la lista y revisa antes de continuar.', { state: impact.state })
      }

      const at = new Date().toISOString()
      const writtenOff: DisableProductResult['writtenOff'] = []

      if (mode === 'WRITE_OFF') {
        for (const unit of impact.units.filter(candidate => candidate.stock > 0)) {
          // Lo comprometido en cuentas se conserva (se podrá cobrar al restaurar). Lo apartado por daño o vencimiento sale: no
          // se puede vender y en un producto desactivado quedaría atascado.
          const target = Math.min(unit.stock, Math.max(0, unit.reserved - unit.blocked))
          const units = unit.stock - target

          if (units <= 0) continue
          const table = unit.unitType === 'PRODUCT' ? PRODUCTS : EXTRAS
          const pk = unit.unitType === 'PRODUCT' ? 'pId' : 'exPid'

          await tx.exec(`UPDATE ${tx.table(table)} SET "stock"=:target,"previousStock"=:previous WHERE "${pk}"=:id AND "stock"=:previous`,
            { target, previous: unit.stock, id: unit.unitId })
          // exec no informa filas afectadas: el guard `stock=:previous` se verifica releyendo.
          const [after] = await tx.query<Row>(`SELECT "stock" FROM ${tx.table(table)} WHERE "${pk}"=:id`, { id: unit.unitId })

          if (Number(after?.stock) !== target) throw new DisableProductError('PRODUCT_STOCK_CHANGED', 'El inventario cambió mientras se desactivaba. Intenta de nuevo.')
          const adjustmentId = randomUUID()
          const detail = `Producto desactivado: ${reason}`
          // La baja sale al costo promedio (Dr 519530 / Cr 1435) en la misma transacción, igual que la merma de
          // AdjustInventoryUseCase. Carga diferida: solo con transacción Sequelize real.
          const costMinor = tx.transaction
            ? await new (require('@modules/inventory_valuation/application/sale-costing') as typeof import('@modules/inventory_valuation/application/sale-costing')).SaleCosting(this.storeId, tx.transaction as never)
              .writeOff(tx, { unit: { unitType: unit.unitType, unitId: unit.unitId }, qty: units, stockAfter: target, adjustmentId, reason: detail, actorId: actor.id, accountingDate: bogotaDate() })
            : null

          await insert(tx, 'stock_history', {
            id: adjustmentId, pId: unit.unitId, delta: -units, type: 'ADJUST',
            meta: JSON.stringify({
              reason: detail, previous: unit.stock, target, reserved: unit.reserved, blocked: unit.blocked, actorId: actor.id,
              approved: unit.reserved > unit.blocked, shortage: 0, unitType: unit.unitType, source: 'product-disabled', ownerPId: pId,
              costMinor: costMinor === null ? null : String(costMinor)
            }),
            createdAt: at, updatedAt: at
          })
          if (tx.transaction) {
            await new (require('../../infrastructure/lots/inventory-lots') as typeof import('../../infrastructure/lots/inventory-lots')).InventoryLots(this.storeId, tx.transaction as never)
              .apply({ unit: { unitType: unit.unitType, unitId: unit.unitId }, delta: -units, movementId: adjustmentId, source: null, hint: { blockedFirst: true } })
          }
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
        committedUnits: mode === 'WRITE_OFF' ? impact.units.reduce((sum, unit) => sum + Math.min(Math.max(0, unit.stock), Math.max(0, unit.reserved - unit.blocked)), 0) : 0,
        keptUnits: mode === 'KEEP' ? impact.totalUnits : 0
      }
    })
  }
}
