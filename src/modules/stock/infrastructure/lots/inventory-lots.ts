import { randomUUID } from 'node:crypto'

import { Op, QueryTypes, type Transaction } from 'sequelize'
import { SequelizeProductExtra } from '@modules/product_extra/infrastructure/db/sequelize/models/sequelize-product-extra.model/sequelize-product-extra.model'
import { SequelizeProductModel } from '@modules/products/infrastructure/db/sequelize/models/sequelize-product.model'
import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'
import { getTenantName } from '@shared/utils/tenant.utils'

import {
  choosableOf, InventoryLotError, lostChoices, type LotAllocation, type LotOrigin, lotOriginOf, type LotReservation, type LotState, type LotTake, matchesOrigin, type OriginDemand, originRank, planLotExit, planLotReturn, planSaleExit, settleAllocations
} from '../../domain/inventory-lots'
import type { InventoryUnitRef } from '../../domain/inventory-reservation'
import { STOCK_SWITCH_OFF, STOCK_SWITCH_ON } from '../../domain/stock-movement'
import {
 INVENTORY_LOT_ALLOCATIONS, INVENTORY_LOTS, SequelizeInventoryLotAllocationModel, SequelizeInventoryLotModel, SequelizeInventoryLotMoveModel
} from '../db/sequelize/models/sequelize-inventory-lot.models'
import { SequelizeStockHistory } from '../db/sequelize/models/sequelize-stock-history.model'
import {
 consumedLotsOf, type LotAssignment, memoryOf, takeSaleDemand
} from '../reservations/reservation-sql'
import { sequelizeStockHistoryProbe, tableHasColumns } from '../stock-history-source'
import { storeToday } from './store-today'

type Row = Record<string, unknown>

/** Datos de procedencia que solo conoce quien registra el movimiento. */
export interface LotHint {
  /** Lote elegido para la salida; debe cubrirla completa. */
  lotId?: string | null
  /** Baja de toda la existencia libre: sale primero lo apartado de cualquier lote. */
  blockedFirst?: boolean
  /** Origen elegido al vender (`parseStockOrigin`); debe cubrir la salida completa. */
  stockOrigin?: string | null
  /** Línea de recepción: crea el lote al recibir y lo ubica al revertir o devolver al proveedor. */
  receiptLineId?: string | null
  thirdPartyId?: string | null
  lotCode?: string | null
  expiresAt?: string | null
  /** Venta que se reintegra. */
  saleRef?: string | null
}

export interface LotMovement {
  unit: InventoryUnitRef
  delta: number
  movementId: string
  source: { type: string, id: string } | null
  meta?: Record<string, unknown>
  unitCostMinor?: bigint | null
  hint?: LotHint
}

type StoredLot = LotState & { receiptLineId: string | null, origin: LotOrigin, thirdPartyId: string | null, expiresAt: string | null, expired: boolean }
type MoveKind = 'ENTRY' | 'EXIT' | 'RETURN' | 'RECONCILE' | 'HOLD'

/** ¿El comercio ya tiene los lotes? Sin la migración el inventario funciona igual, solo que sin procedencia. */
export const lotsReady = async (storeId: string, transaction?: Transaction | null): Promise<boolean> =>
  await tableHasColumns(sequelizeStockHistoryProbe(connect(), getTenantName(storeId), transaction), INVENTORY_LOTS, ['qtyOnHand', 'blockedQty'])

const LOT_HOLD = 'LOT_HOLD'
const WAITLIST = 'PENDING_SALE_LINE'
/** Identificador ordenable: varias asignaciones caen en el mismo milisegundo y la devolución depende de cuál salió primero. */
let sequence = 0
const moveId = (atMs: number): string => {
  sequence = (sequence + 1) % 1_679_616

  return `${atMs.toString(36).padStart(9, '0')}-${sequence.toString(36).padStart(4, '0')}-${randomUUID().replace(/-/g, '').slice(0, 20)}`
}

/**
 * Lotes en la transacción del movimiento que los cambia. Se llama DESPUÉS de actualizar la existencia y con la unidad
 * ya bloqueada por quien la movió. Invariante: Σ qtyOnHand = existencia física (nunca negativa); si alguna vía movió
 * existencias sin avisar, el siguiente movimiento lo concilia y deja la traza (RECONCILE).
 */
export class InventoryLots {
  private readonly schema: string

  constructor (private readonly storeId: string, private readonly transaction: Transaction) { this.schema = getTenantName(storeId) }

  private get lots () { return SequelizeInventoryLotModel.schema(this.schema) }

  private get allocations () { return SequelizeInventoryLotAllocationModel.schema(this.schema) }

  private get moves () { return SequelizeInventoryLotMoveModel.schema(this.schema) }

  /** Refleja un movimiento del kardex en los lotes. */
  async apply (movement: LotMovement): Promise<void> {
    if (movement.delta === 0) return
    if (!await lotsReady(this.storeId, this.transaction)) {
      if (movement.hint?.lotId || movement.hint?.stockOrigin) throw new InventoryLotError('INVENTORY_LOTS_UNAVAILABLE', 'Este comercio todavía no lleva las existencias por origen')

      return
    }
    const { unit, delta } = movement
    const physical = await this.physical(unit)
    const after = Math.max(0, physical)
    const before = Math.max(0, physical - delta)

    await this.reconcile(unit, before, movement)
    if (delta > 0) await this.enter(movement)
    else await this.exit(movement, Math.min(-delta, before))
    // Entrada con existencia negativa previa: parte de lo que entra ya se había vendido.
    await this.reconcile(unit, after, movement)
    await this.settle(unit)
  }

  /** Concilia la unidad sin movimiento de existencias: al activar el control, lo que ya había debe tener lote. */
  async align (unit: InventoryUnitRef): Promise<void> {
    if (!await lotsReady(this.storeId, this.transaction)) return
    await this.reconcile(unit, Math.max(0, await this.physical(unit)))
  }

  /**
   * Lo vencido deja de venderse: aparta lo libre de cada lote cuya fecha ya pasó (el mismo día aún se vende). Lo que una
   * cuenta ya tenía asignado se respeta. Se llama con la unidad bloqueada y ANTES de leer su disponibilidad.
   * @returns Unidades de inventario a las que se les apartó algo.
   */
  async expire (units: readonly InventoryUnitRef[]): Promise<InventoryUnitRef[]> {
    const changed: InventoryUnitRef[] = []

    if (units.length === 0 || !await lotsReady(this.storeId, this.transaction)) return changed
    for (const unit of units) {
      const dated = await this.lots.count({ where: { unitType: unit.unitType, unitId: unit.unitId, qtyOnHand: { [Op.gt]: 0 }, expiresAt: { [Op.ne]: null } }, transaction: this.transaction })

      if (dated === 0) continue
      const own = consumedLotsOf(this.transaction, unit.unitType, unit.unitId)
      const { kept } = memoryOf(this.transaction, unit.unitType, unit.unitId)

      for (const lot of await this.open(unit)) {
        if (!lot.expired) continue
        // Lo de la cuenta que se está cobrando o volviendo a guardar ya no figura reservado, pero sigue siendo suyo.
        const free = lot.qtyOnHand - lot.blockedQty - (lot.reservedQty ?? 0) - (own.get(lot.id) ?? 0) - (kept.get(lot.id) ?? 0)

        if (free <= 0) continue
        const note = `Venció el ${lot.expiresAt}`

        await this.lots.update({ blockedQty: lot.blockedQty + free, blockReason: note }, { where: { id: lot.id }, transaction: this.transaction })
        await this.trace(unit, { lotId: lot.id, kind: 'HOLD', qty: 0, blockedDelta: free, note, actorId: 'system' })
        await this.syncHold(unit, lot.id, lot.blockedQty + free, 'system')
        changed.push(unit)
      }
    }

    return changed
  }

  /**
   * Recuerda lo que una cuenta tiene antes de cobrarla o volver a guardarla. `ordered` es lo que pidió (con su origen);
   * `keepExpired` conserva para ella lo que ya tenía asignado de lotes vencidos (N10).
   */
  async remember (where: string, params: Record<string, unknown>, ordered: ReadonlyArray<OriginDemand & { pId: string }>, keepExpired: boolean): Promise<void> {
    if (!await lotsReady(this.storeId, this.transaction)) return
    const assigned = await this.allocated(where, params)
    const units = new Map<string, InventoryUnitRef>(assigned.map(({ unitType, unitId }) => [`${unitType}:${unitId}`, { unitType, unitId }]))

    for (const unit of units.values()) {
      const own = assigned.filter(item => item.unitType === unit.unitType && item.unitId === unit.unitId)
      const lots = await this.open(unit)
      const memory = memoryOf(this.transaction, unit.unitType, unit.unitId)

      memory.lost = lostChoices(unit.unitType === 'PRODUCT' ? ordered.filter(line => line.pId === unit.unitId) : [], lots, new Map(own.map(item => [item.lotId, item.pinnedQty])))
      if (keepExpired) memory.kept = new Map(own.filter(item => lots.some(lot => lot.id === item.lotId && lot.expired)).map(item => [item.lotId, item.qty]))
    }
  }

  /** ¿La cuenta que se vuelve a guardar conserva unidades vencidas de este producto? */
  keeps (unit: InventoryUnitRef): boolean { return memoryOf(this.transaction, unit.unitType, unit.unitId).kept.size > 0 }

  /** Termina el guardado: lo vencido que la cuenta ya no pidió queda apartado. */
  async forgetKept (units: readonly InventoryUnitRef[]): Promise<InventoryUnitRef[]> {
    const touched = units.filter(unit => this.keeps(unit))

    for (const unit of touched) memoryOf(this.transaction, unit.unitType, unit.unitId).kept.clear()

    return await this.expire(touched)
  }

  /**
   * Fija a una reserva recién creada las unidades del origen elegido, que debe cubrirla completa (salvo lo que la cuenta ya
   * había perdido por una merma: queda automático). Si la reserva ya tiene lotes, no cambia nada.
   */
  async pin (unit: InventoryUnitRef, reservationId: string, quantity: number, stockOrigin: string): Promise<void> {
    if (!await lotsReady(this.storeId, this.transaction)) throw new InventoryLotError('INVENTORY_LOTS_UNAVAILABLE', 'Este comercio todavía no lleva las existencias por origen')
    if (await this.allocations.count({ where: { reservationId }, transaction: this.transaction }) > 0) return
    const { kept, lost } = memoryOf(this.transaction, unit.unitType, unit.unitId)
    const lots = (await this.open(unit)).filter(lot => matchesOrigin(lot, stockOrigin))
    let pending = quantity
    const assign = async (lot: StoredLot, limit: number): Promise<number> => {
      const qty = Math.min(pending, choosableOf(lot), limit)

      if (qty <= 0) return 0
      await this.allocations.create({ reservationId, lotId: lot.id, ...unit, qty, pinned: true }, { transaction: this.transaction })
      pending -= qty

      return qty
    }

    for (const lot of lots) if (lot.expired) kept.set(lot.id, (kept.get(lot.id) ?? 0) - await assign(lot, kept.get(lot.id) ?? 0))
    // Lo vencido no se elige: de esos lotes solo vale lo que la cuenta ya tenía.
    const sellable = lots.filter(lot => !lot.expired)
    const free = sellable.reduce((sum, lot) => sum + choosableOf(lot), 0)
    const moved = Math.max(0, pending - free)

    if (moved > (lost.get(stockOrigin) ?? 0)) throw this.insufficient(quantity - pending + free, stockOrigin)
    if (moved > 0) lost.set(stockOrigin, lost.get(stockOrigin)! - moved)
    for (const lot of sellable) await assign(lot, pending)
  }

  /**
   * Completa una reserva con lo vencido que la cuenta ya tenía: lo que nadie eligió y lo que una merma pasó a otro lote. Se
   * llama cuando todas las líneas ya fijaron su elección, para no quitarles nada.
   */
  async fillKept (unit: InventoryUnitRef, reservationId: string, quantity: number): Promise<void> {
    const rows = await this.allocations.findAll({ attributes: ['lotId', 'qty'], where: { reservationId }, raw: true, transaction: this.transaction }) as unknown as Row[]
    const { kept } = memoryOf(this.transaction, unit.unitType, unit.unitId)
    let pending = quantity - rows.reduce((sum, row) => sum + Number(row.qty), 0)

    for (const lot of await this.open(unit)) {
      const qty = Math.min(pending, choosableOf(lot), kept.get(lot.id) ?? 0)

      if (qty <= 0 || rows.some(row => String(row.lotId) === lot.id)) continue
      await this.allocations.create({ reservationId, lotId: lot.id, ...unit, qty, pinned: false }, { transaction: this.transaction })
      kept.set(lot.id, kept.get(lot.id)! - qty)
      pending -= qty
    }
  }

  /** Asignaciones vivas de la unidad: el apagado del control las guarda en su movimiento para poder reponerlas. */
  async assignments (unit: InventoryUnitRef): Promise<LotAssignment[]> {
    if (!await lotsReady(this.storeId, this.transaction)) return []
    // SQL plano: la tabla de reservas no tiene modelo registrado.
    const rows = await connect().query(`SELECT r."sourceType",r."sourceId",r."sessionId",a."lotId",a."qty",a."pinned" FROM ${this.table(INVENTORY_LOT_ALLOCATIONS)} a
      JOIN ${this.table('inventory_reservations')} r ON r."reservationId"=a."reservationId" AND r."status"='ACTIVE'
      WHERE a."unitType"=:unitType AND a."unitId"=:unitId ORDER BY r."createdAt",r."reservationId",a."lotId"`, { type: QueryTypes.SELECT, replacements: { ...unit }, transaction: this.transaction }) as Row[]

    return rows.map(row => ({ sourceType: String(row.sourceType), sourceId: String(row.sourceId), sessionId: String(row.sessionId), lotId: String(row.lotId), qty: Number(row.qty), pinned: Boolean(row.pinned) }))
  }

  /**
   * Al reactivar el control, devuelve a las cuentas el origen que habían elegido y lo vencido que ya tenían. Las mesas, de
   * lo guardado al apagar; los pedidos en espera, de su carrito (`orders`: pedido → lo que pide). Nunca falla: lo que ya no
   * cabe, o lo elegido en una mesa con el control apagado (la línea no lo guarda), queda en orden de entrada.
   */
  async reassign (unit: InventoryUnitRef, orders: ReadonlyMap<string, readonly OriginDemand[]>): Promise<void> {
    const { before } = memoryOf(this.transaction, unit.unitType, unit.unitId)

    if ((before.length === 0 && orders.size === 0) || !await lotsReady(this.storeId, this.transaction)) return
    // SQL plano: la tabla de reservas no tiene modelo registrado.
    const rows = await connect().query(`SELECT "reservationId","sourceType","sourceId","quantity"-"consumedQty"-"releasedQty" AS "outstanding" FROM ${this.table('inventory_reservations')}
      WHERE "unitType"=:unitType AND "unitId"=:unitId AND "status"='ACTIVE' AND "sourceType"<>'LOT_HOLD' ORDER BY "createdAt","reservationId"`, { type: QueryTypes.SELECT, replacements: { ...unit }, transaction: this.transaction }) as Row[]
    const lots = await this.open(unit, [])
    const left = new Map(rows.map(row => [String(row.reservationId), Number(row.outstanding)]))
    const room = new Map(lots.map(lot => [lot.id, lot.qtyOnHand - lot.blockedQty]))
    const result = new Map<string, LotAllocation & { reservationId: string }>()
    // El pedido en espera vuelve en una sola reserva (su id); la mesa, en una por línea.
    const reservationOf = (item: { sourceType: string, sourceId: string, sessionId: string }): string | undefined => {
      const sourceId = item.sourceType === WAITLIST ? item.sessionId : item.sourceId
      const row = rows.find(candidate => candidate.sourceType === item.sourceType && candidate.sourceId === sourceId)

      return row && String(row.reservationId)
    }
    const give = (reservationId: string | undefined, lotId: string, wanted: number, pinned: boolean): number => {
      const qty = reservationId === undefined ? 0 : Math.min(wanted, room.get(lotId) ?? 0, left.get(reservationId)!)

      if (reservationId === undefined || qty <= 0) return 0
      const current = result.get(`${reservationId}|${lotId}`)

      result.set(`${reservationId}|${lotId}`, { reservationId, lotId, qty: (current?.qty ?? 0) + qty, pinned: pinned || current?.pinned === true })
      room.set(lotId, room.get(lotId)! - qty)
      left.set(reservationId, left.get(reservationId)! - qty)

      return qty
    }
    const expired = new Set(lots.filter(lot => lot.expired).map(lot => lot.id))
    const held = before.map(item => ({ ...item }))

    for (const item of held) if (item.pinned && item.sourceType !== WAITLIST) item.qty -= give(reservationOf(item), item.lotId, item.qty, true)
    const choices = [...orders].flatMap(([sessionId, demands]) => demands.flatMap(({ quantity, stockOrigin }) => stockOrigin === null ? [] : [{ sessionId, quantity, stockOrigin }]))

    for (const { sessionId, quantity, stockOrigin } of choices.sort((a, b) => originRank(a.stockOrigin) - originRank(b.stockOrigin))) {
      const reservationId = reservationOf({ sourceType: WAITLIST, sourceId: sessionId, sessionId })
      let pending = quantity

      for (const lot of lots.filter(item => matchesOrigin(item, stockOrigin))) {
        if (!expired.has(lot.id)) { pending -= give(reservationId, lot.id, pending, true); continue }
        for (const item of held) {
          if (item.sourceType !== WAITLIST || item.sessionId !== sessionId || item.lotId !== lot.id) continue
          const qty = give(reservationId, lot.id, Math.min(pending, item.qty), true)

          item.qty -= qty
          pending -= qty
        }
      }
    }
    for (const item of held) if (expired.has(item.lotId)) give(reservationOf(item), item.lotId, item.qty, false)
    if (result.size === 0) return
    await this.allocations.destroy({ where: { reservationId: [...new Set([...result.values()].map(item => item.reservationId))] }, transaction: this.transaction })
    for (const item of result.values()) await this.allocations.create({ ...item, ...unit }, { transaction: this.transaction })
  }

  /** Reparte las reservas vivas de la unidad entre sus lotes. Se llama tras cualquier cambio de existencias o reservas. */
  async settle (unit: InventoryUnitRef): Promise<void> {
    if (!await lotsReady(this.storeId, this.transaction)) return
    const live = await this.live(unit)

    if (live.length === 0) return
    const lots = await this.open(unit, live)
    // Lo que la cuenta que se está cobrando todavía no descuenta no está libre para nadie más.
    const own = consumedLotsOf(this.transaction, unit.unitType, unit.unitId)
    const wanted = settleAllocations(lots.map(lot => ({ ...lot, blockedQty: lot.blockedQty + (own.get(lot.id) ?? 0) })), live)

    for (const { id: reservationId, allocations } of live) {
      const next = wanted.get(reservationId) ?? []

      for (const old of allocations) {
        if (!next.some(item => item.lotId === old.lotId)) await this.allocations.destroy({ where: { reservationId, lotId: old.lotId }, transaction: this.transaction })
      }
      for (const item of next) {
        const old = allocations.find(row => row.lotId === item.lotId)

        if (!old) await this.allocations.create({ reservationId, ...item, unitType: unit.unitType, unitId: unit.unitId }, { transaction: this.transaction })
        else if (old.qty !== item.qty || old.pinned !== item.pinned) await this.allocations.update({ qty: item.qty, pinned: item.pinned }, { where: { reservationId, lotId: item.lotId }, transaction: this.transaction })
      }
    }
  }

  /** Unidades asignadas por lote en las reservas que cumplen `where` (condición interna de InventoryLedger). */
  async allocated (where: string, params: Record<string, unknown>): Promise<Array<InventoryUnitRef & { lotId: string, qty: number, pinnedQty: number }>> {
    if (!await lotsReady(this.storeId, this.transaction)) return []
    // SQL plano: la tabla de reservas no tiene modelo registrado.
    const rows = await connect().query(`SELECT "unitType","unitId","lotId",SUM("qty") AS "qty",SUM(CASE WHEN "pinned" THEN "qty" ELSE 0 END) AS "pinnedQty" FROM ${this.table(INVENTORY_LOT_ALLOCATIONS)}
      WHERE "reservationId" IN (SELECT "reservationId" FROM ${this.table('inventory_reservations')} WHERE ${where}) GROUP BY "unitType","unitId","lotId"`,
    { type: QueryTypes.SELECT, replacements: params, transaction: this.transaction }) as Row[]

    return rows.map(row => ({ unitType: row.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(row.unitId), lotId: String(row.lotId), qty: Number(row.qty), pinnedQty: Number(row.pinnedQty) }))
  }

  /** Reservas vivas con su asignación, de la más antigua a la más reciente. Lo apartado (LOT_HOLD) vive en el lote. */
  private async live (unit: InventoryUnitRef): Promise<LotReservation[]> {
    if (!await tableHasColumns(sequelizeStockHistoryProbe(connect(), this.schema, this.transaction), 'inventory_reservations', ['reservationId'])) return []
    // SQL plano: la tabla de reservas no tiene modelo registrado (mismo acceso que InventoryLedger).
    const rows = await connect().query(`SELECT r."reservationId",r."quantity"-r."consumedQty"-r."releasedQty" AS "outstanding",a."lotId",a."qty",a."pinned"
      FROM ${this.table('inventory_reservations')} r LEFT JOIN ${this.table(INVENTORY_LOT_ALLOCATIONS)} a ON a."reservationId"=r."reservationId"
      WHERE r."unitType"=:unitType AND r."unitId"=:unitId AND r."status"='ACTIVE' AND r."sourceType"<>'LOT_HOLD'
      ORDER BY r."createdAt",r."reservationId",a."lotId"`, { type: QueryTypes.SELECT, replacements: { ...unit }, transaction: this.transaction }) as Row[]
    const result = new Map<string, { id: string, outstanding: number, allocations: LotAllocation[] }>()

    for (const row of rows) {
      const id = String(row.reservationId)
      const item = result.get(id) ?? { id, outstanding: Number(row.outstanding), allocations: [] }

      if (row.lotId != null) item.allocations.push({ lotId: String(row.lotId), qty: Number(row.qty), pinned: Boolean(row.pinned) })
      result.set(id, item)
    }

    return [...result.values()]
  }

  private table (name: string): string { return connect().getDialect() === 'postgres' ? `"${this.schema}"."${name}"` : `"${this.schema}.${name}"` }

  /** El origen elegido se respeta o se rechaza: nunca se sustituye por otro en silencio. */
  private assertCovers (lots: readonly StoredLot[], quantity: number, stockOrigin: string): void {
    const free = lots.reduce((sum, lot) => sum + choosableOf(lot), 0)

    if (free < quantity) throw this.insufficient(free, stockOrigin)
  }

  private insufficient (free: number, stockOrigin: string): InventoryLotError {
    const name = stockOrigin.startsWith('LOT:') ? 'El lote elegido' : 'El origen elegido'

    return new InventoryLotError('INVENTORY_LOT_INSUFFICIENT', free > 0 ? `${name} solo tiene ${free} ${free === 1 ? 'unidad' : 'unidades'}` : `${name} no tiene unidades disponibles de este producto`)
  }

  /** El producto puede ser un insumo de lo que se vende: el aviso lo nombra. */
  private async unsellable (unit: InventoryUnitRef, wanted: number, sellable: number): Promise<InventoryLotError> {
    const row = (unit.unitType === 'PRODUCT'
      ? await SequelizeProductModel.schema(this.schema).findOne({ attributes: [['pName', 'name']], where: { pId: unit.unitId }, raw: true, transaction: this.transaction })
      : await SequelizeProductExtra.schema(this.schema).findOne({ attributes: [['extraName', 'name']], where: { exPid: unit.unitId }, raw: true, transaction: this.transaction })) as unknown as Row | null

    return new InventoryLotError('INVENTORY_LOT_UNSELLABLE', `No se puede vender «${String(row?.name ?? 'este producto').trim()}»: se necesitan ${wanted} y solo hay ${sellable} en buen estado. Las demás están vencidas o apartadas por daño. Registra una entrada de inventario o quita el producto de la cuenta.`)
  }

  async unitOf (lotId: string): Promise<InventoryUnitRef> {
    const lot = await this.lots.findOne({ attributes: ['unitType', 'unitId'], where: { id: lotId, idStore: this.storeId }, raw: true, transaction: this.transaction }) as unknown as Row | null

    if (!lot) throw new InventoryLotError('INVENTORY_LOT_NOT_FOUND', 'El lote no existe')

    return { unitType: lot.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(lot.unitId) }
  }

  /** El costo declarado después para las unidades que no lo tenían; nunca pisa el que un lote ya conoce. */
  async declareCost (unit: InventoryUnitRef, unitCostMinor: bigint): Promise<void> {
    if (!await lotsReady(this.storeId, this.transaction)) return
    await this.lots.update({ unitCostMinor: String(unitCostMinor) }, {
      where: { unitType: unit.unitType, unitId: unit.unitId, unitCostMinor: null, qtyOnHand: { [Op.gt]: 0 } } as never, transaction: this.transaction
    })
  }

  /** Aparta o libera unidades de un lote; `blockedQty` es el total que debe quedar apartado. */
  async hold (lotId: string, blockedQty: number, note: string, actorId: string): Promise<{ unit: InventoryUnitRef, previous: number }> {
    const lot = await this.lots.findOne({
      attributes: ['id', 'unitType', 'unitId', 'qtyOnHand', 'blockedQty', 'blockReason', 'expiresAt'], where: { id: lotId, idStore: this.storeId }, raw: true, transaction: this.transaction
    }) as unknown as Row | null

    if (!lot) throw new InventoryLotError('INVENTORY_LOT_NOT_FOUND', 'El lote no existe')
    const unit: InventoryUnitRef = { unitType: lot.unitType === 'EXTRA' ? 'EXTRA' : 'PRODUCT', unitId: String(lot.unitId) }
    const previous = Number(lot.blockedQty)

    if (!Number.isSafeInteger(blockedQty) || blockedQty < 0 || blockedQty > Number(lot.qtyOnHand)) {
      throw new InventoryLotError('INVENTORY_LOT_QTY_INVALID', `Indica entre 0 y ${Number(lot.qtyOnHand)} unidades`)
    }
    if (blockedQty === previous) return { unit, previous }
    if (blockedQty < previous && lot.expiresAt != null && String(lot.expiresAt) < await storeToday(this.storeId)) {
      throw new InventoryLotError('INVENTORY_LOT_EXPIRED', 'Este lote ya venció: no se puede volver a vender. Regístralo como merma o devuélvelo al proveedor.')
    }
    // Al liberar una parte, lo que sigue apartado conserva su motivo; el recibido explica la liberación y queda en el movimiento.
    const kept = blockedQty < previous && lot.blockReason ? String(lot.blockReason) : note

    await this.lots.update({ blockedQty, blockReason: blockedQty > 0 ? kept : null }, { where: { id: lotId }, transaction: this.transaction })
    await this.trace(unit, { lotId, kind: 'HOLD', qty: 0, blockedDelta: blockedQty - previous, note, actorId })
    await this.syncHold(unit, lotId, blockedQty, actorId)
    await this.settle(unit)

    return { unit, previous }
  }

  /** Unidades apartadas del lote elegido (o de la recepción): quien saca justo esas no compite con su propio bloqueo. */
  async blockedOf (unit: InventoryUnitRef, hint: LotHint | undefined): Promise<number> {
    if (!hint || (!hint.lotId && !hint.receiptLineId) || !await lotsReady(this.storeId, this.transaction)) return 0
    const lot = (await this.open(unit)).find(item => this.matches(item, hint))

    return lot?.blockedQty ?? 0
  }

  private matches (lot: StoredLot, hint: LotHint): boolean {
    if (hint.lotId) return lot.id === hint.lotId

    return Boolean(hint.receiptLineId) && lot.receiptLineId === hint.receiptLineId
  }

  private async physical (unit: InventoryUnitRef): Promise<number> {
    const row = unit.unitType === 'PRODUCT'
      ? await SequelizeProductModel.schema(this.schema).findOne({ attributes: ['stock'], where: { pId: unit.unitId }, raw: true, transaction: this.transaction })
      : await SequelizeProductExtra.schema(this.schema).findOne({ attributes: ['stock'], where: { exPid: unit.unitId }, raw: true, transaction: this.transaction })

    return Number((row as unknown as Row | null)?.stock ?? 0)
  }

  /** Lotes con unidades, del más antiguo al más reciente, con lo que cada uno tiene asignado a cuentas. */
  private async open (unit: InventoryUnitRef, live?: readonly LotReservation[]): Promise<StoredLot[]> {
    const rows = await this.lots.findAll({
      attributes: ['id', 'qtyOnHand', 'blockedQty', 'receiptLineId', 'origin', 'thirdPartyId', 'expiresAt'], where: { unitType: unit.unitType, unitId: unit.unitId, qtyOnHand: { [Op.gt]: 0 } },
      order: [['receivedAtMs', 'ASC'], ['id', 'ASC']], raw: true, transaction: this.transaction
    }) as unknown as Row[]
    const [reserved, pinned] = [new Map<string, number>(), new Map<string, number>()]

    for (const { allocations } of rows.length === 0 ? [] : live ?? await this.live(unit)) {
      for (const item of allocations) {
        reserved.set(item.lotId, (reserved.get(item.lotId) ?? 0) + item.qty)
        if (item.pinned) pinned.set(item.lotId, (pinned.get(item.lotId) ?? 0) + item.qty)
      }
    }
    const text = (value: unknown): string | null => value == null ? null : String(value)
    const today = rows.some(row => row.expiresAt != null) ? await storeToday(this.storeId) : ''

    return rows.map(row => {
      const id = String(row.id)

      return {
        id, qtyOnHand: Number(row.qtyOnHand), blockedQty: Number(row.blockedQty), reservedQty: reserved.get(id) ?? 0, pinnedQty: pinned.get(id) ?? 0,
        receiptLineId: text(row.receiptLineId), origin: row.origin as LotOrigin, thirdPartyId: text(row.thirdPartyId), expiresAt: text(row.expiresAt), expired: row.expiresAt != null && String(row.expiresAt) < today
      }
    })
  }

  private async enter (movement: LotMovement): Promise<void> {
    const { unit, source, hint } = movement
    let qty = movement.delta

    if (source?.type === 'REFUND' && hint?.saleRef) {
      const { gives, unknown } = planLotReturn(await this.soldBy(unit, hint.saleRef), qty)

      for (const give of gives) {
        await this.lots.increment({ qtyOnHand: give.qty }, { where: { id: give.lotId }, transaction: this.transaction })
        await this.trace(unit, { lotId: give.lotId, kind: 'RETURN', qty: give.qty, movementId: movement.movementId, saleRef: hint.saleRef })
      }
      qty = unknown
    }
    if (movement.meta?.reason === STOCK_SWITCH_ON) qty = await this.restore(movement, qty)
    if (qty > 0) await this.create(movement, qty)
  }

  /**
   * Al volver a activar el control, las unidades regresan a los lotes que vació el apagado, con lo que tenían apartado y
   * su motivo (`blockReason` sigue en el lote). Solo si el apagado fue el último movimiento de la unidad.
   * @returns Unidades sin lote conocido.
   */
  private async restore ({ unit, movementId }: LotMovement, qty: number): Promise<number> {
    const where = { unitType: unit.unitType, unitId: unit.unitId }
    const last = await this.moves.findOne({ attributes: ['movementId'], where: { ...where, movementId: { [Op.ne]: null } } as never, order: [['atMs', 'DESC'], ['id', 'DESC']], raw: true, transaction: this.transaction }) as unknown as Row | null

    if (!last) return qty
    const cause = await SequelizeStockHistory.schema(this.schema).findOne({ attributes: ['meta'], where: { id: String(last.movementId) }, raw: true, transaction: this.transaction }) as unknown as Row | null
    const meta = (typeof cause?.meta === 'string' ? JSON.parse(cause.meta) : cause?.meta) as Row | null | undefined

    if (meta?.reason !== STOCK_SWITCH_OFF) return qty
    const taken = await this.moves.findAll({ attributes: ['lotId', 'qty', 'blockedDelta'], where: { ...where, movementId: String(last.movementId), kind: 'EXIT' }, order: [['atMs', 'ASC'], ['id', 'ASC']], raw: true, transaction: this.transaction }) as unknown as Row[]
    let pending = qty

    memoryOf(this.transaction, unit.unitType, unit.unitId).before = Array.isArray(meta.assignments) ? meta.assignments as LotAssignment[] : []
    for (const move of taken) {
      const lotId = String(move.lotId)
      const back = Math.min(pending, -Number(move.qty))
      const blocked = Math.min(back, -Number(move.blockedDelta))

      if (back <= 0) continue
      await this.lots.increment({ qtyOnHand: back, blockedQty: blocked }, { where: { id: lotId }, transaction: this.transaction })
      await this.trace(unit, { lotId, kind: 'RETURN', qty: back, blockedDelta: blocked, movementId })
      if (blocked > 0) await this.syncHold(unit, lotId, blocked, 'system')
      pending -= back
    }

    return pending
  }

  /** Lo que la venta sacó de cada lote y aún no se ha reintegrado, en orden de salida. */
  private async soldBy (unit: InventoryUnitRef, saleRef: string): Promise<Array<{ lotId: string, qty: number }>> {
    const rows = await this.moves.findAll({
      attributes: ['lotId', 'qty'], where: { saleRef, unitType: unit.unitType, unitId: unit.unitId }, order: [['atMs', 'ASC'], ['id', 'ASC']], raw: true, transaction: this.transaction
    }) as unknown as Row[]
    const net = new Map<string, number>()

    for (const row of rows) net.set(String(row.lotId), (net.get(String(row.lotId)) ?? 0) - Number(row.qty))

    return [...net].filter(([, qty]) => qty > 0).map(([lotId, qty]) => ({ lotId, qty }))
  }

  private async create (movement: LotMovement, qty: number): Promise<void> {
    const { unit, source, hint, meta = {} } = movement
    const lotId = randomUUID()
    const origin = lotOriginOf(source?.type ?? null, meta)

    await this.lots.create({
      id: lotId, idStore: this.storeId, unitType: unit.unitType, unitId: unit.unitId, origin, qtyInitial: qty, qtyOnHand: qty, blockedQty: 0,
      unitCostMinor: movement.unitCostMinor == null ? null : String(movement.unitCostMinor), lotCode: hint?.lotCode ?? null, expiresAt: hint?.expiresAt ?? null,
      thirdPartyId: hint?.thirdPartyId ?? null, sourceDocType: source?.type ?? null, sourceDocId: source?.id ?? null, receiptLineId: hint?.receiptLineId ?? null,
      receivedAtMs: Date.now()
    }, { transaction: this.transaction })
    await this.trace(unit, { lotId, kind: 'ENTRY', qty, movementId: movement.movementId, saleRef: null })
  }

  private async exit (movement: LotMovement, qty: number): Promise<void> {
    const { unit, hint, source } = movement
    const lots = await this.open(unit)
    const saleRef = source?.type === 'SALE' ? source.id : null

    if (saleRef !== null) {
      const own = consumedLotsOf(this.transaction, unit.unitType, unit.unitId)
      const demand = { quantity: -movement.delta, stockOrigin: hint?.stockOrigin ?? null }
      const { lost } = memoryOf(this.transaction, unit.unitType, unit.unitId)
      const pending = takeSaleDemand(this.transaction, unit.unitType, unit.unitId, demand)
      const plan = planSaleExit(lots, qty, { stockOrigin: demand.stockOrigin, pending, own, lost })

      // Una venta no toca lo apartado del origen elegido; una merma o devolución de ese lote, sí.
      if (demand.stockOrigin !== null && (!plan.covered || qty < demand.quantity)) throw this.insufficient(plan.chosenQty, demand.stockOrigin)
      // Lo que queda está vencido o apartado y la cuenta no lo tenía: no se vende.
      if (plan.missing > 0) throw await this.unsellable(unit, qty, qty - plan.missing)
      for (const [lotId, used] of plan.ownUsed) if (used > 0) own.set(lotId, own.get(lotId)! - used)
      if (demand.stockOrigin !== null && plan.movedQty > 0) lost.set(demand.stockOrigin, lost.get(demand.stockOrigin)! - plan.movedQty)
      await this.take(unit, plan.takes, lots, { kind: 'EXIT', movementId: movement.movementId, saleRef })

      return
    }
    const chosen = hint ? lots.filter(lot => this.matches(lot, hint)) : []

    if (hint?.lotId) this.assertCovers(chosen.map(lot => ({ ...lot, blockedQty: 0, pinnedQty: 0 })), -movement.delta, `LOT:${hint.lotId}`)
    await this.take(unit, planLotExit(lots, qty, { preferred: (hint?.blockedFirst ? lots : chosen).map(lot => lot.id) }).takes, lots, { kind: 'EXIT', movementId: movement.movementId, saleRef })
  }

  private async take (unit: InventoryUnitRef, takes: readonly LotTake[], lots: readonly StoredLot[], move: { kind: MoveKind, movementId: string | null, saleRef: string | null }): Promise<void> {
    for (const take of takes) {
      const lot = lots.find(item => item.id === take.lotId)!
      const blockedQty = lot.blockedQty - take.blocked

      await this.lots.update({ qtyOnHand: lot.qtyOnHand - take.qty, ...(take.blocked > 0 ? { blockedQty } : {}) }, { where: { id: take.lotId }, transaction: this.transaction })
      await this.trace(unit, { lotId: take.lotId, kind: move.kind, qty: -take.qty, blockedDelta: -take.blocked, movementId: move.movementId, saleRef: move.saleRef })
      if (take.blocked > 0) await this.syncHold(unit, take.lotId, blockedQty, 'system')
    }
  }

  /** Lleva Σ lotes a `target`. Lo que sobra sale en orden de entrada; lo que falta entra como LEGACY, sin inventar origen. */
  private async reconcile (unit: InventoryUnitRef, target: number, movement?: LotMovement): Promise<void> {
    const lots = await this.open(unit)
    const total = lots.reduce((sum, lot) => sum + lot.qtyOnHand, 0)

    if (total === target) return
    if (total > target) {
      await this.take(unit, planLotExit(lots, total - target).takes, lots, { kind: 'RECONCILE', movementId: movement?.movementId ?? null, saleRef: null })

      return
    }
    const lotId = randomUUID()
    const qty = target - total

    await this.lots.create({
      id: lotId, idStore: this.storeId, unitType: unit.unitType, unitId: unit.unitId, origin: 'LEGACY', qtyInitial: qty, qtyOnHand: qty, blockedQty: 0,
      // Ya estaban antes de este movimiento: salen primero que lo que entra ahora.
      receivedAtMs: Date.now() - 1
    }, { transaction: this.transaction })
    await this.trace(unit, { lotId, kind: 'RECONCILE', qty })
  }

  private async trace (unit: InventoryUnitRef, move: { lotId: string, kind: MoveKind, qty: number, blockedDelta?: number, movementId?: string | null, saleRef?: string | null, note?: string, actorId?: string }): Promise<void> {
    const atMs = Date.now()

    await this.moves.create({
      id: moveId(atMs), unitType: unit.unitType, unitId: unit.unitId, blockedDelta: 0, movementId: null, saleRef: null, note: null, actorId: null, atMs, ...move
    }, { transaction: this.transaction })
  }

  /** El compromiso de lo apartado, en la misma tabla que las cuentas: todos los canales dejan de ofrecerlo. */
  private async syncHold (unit: InventoryUnitRef, lotId: string, quantity: number, actorId: string): Promise<void> {
    const db = connect()
    const table = this.table('inventory_reservations')

    // SQL plano: la tabla de reservas no tiene modelo registrado (mismo acceso que InventoryLedger).
    await db.query(`INSERT INTO ${table}
      ("reservationId","idStore","unitType","unitId","sourceType","sourceId","sessionId","tableId","quantity","consumedQty","releasedQty","status","createdBy","createdAt","updatedAt","version")
      VALUES (:id,:store,:unitType,:unitId,:source,:lotId,:lotId,:source,:quantity,0,:released,:status,:actor,:at,:at,1)
      ON CONFLICT ("sourceType","sourceId","unitType","unitId") DO UPDATE SET
        "quantity"=excluded."quantity","releasedQty"=excluded."releasedQty","status"=excluded."status","updatedAt"=excluded."updatedAt"`, {
      replacements: {
        id: randomUUID(), store: this.storeId, unitType: unit.unitType, unitId: unit.unitId, source: LOT_HOLD, lotId, quantity: Math.max(quantity, 1),
        released: quantity > 0 ? 0 : 1, status: quantity > 0 ? 'ACTIVE' : 'RELEASED', actor: actorId, at: new Date().toISOString()
      },
      transaction: this.transaction
    })
  }
}
