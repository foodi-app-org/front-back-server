import { randomUUID } from 'node:crypto'

import type { TransactionPort } from '@modules/cash_management/domain/repositories/cash.repository'
import { expandRecipeLines } from '@modules/recipes/infrastructure/expand-recipe-lines'
import { InventoryLotError } from '@modules/stock/domain/inventory-lots'
import { InventoryLedger, InventoryUnavailableError } from '@modules/stock/infrastructure/reservations/inventory-ledger'
import { handlesWaitlistOrder } from '@shared/infrastructure/authorization/visibility-scope'

import {
  ACTIVE_STATUSES,
  assertWritable,
  canClaim,
  MAX_REFERENCE_LENGTH,
  normalizeSaveInput,
  type PendingSale,
  PendingSaleError,
  type PendingSaleStatus,
  reservationLines,
  type SavePendingSaleInput,
  snapshotDiscount
} from '../domain/pending-sale'

type Row = Record<string, unknown>

/** Ejecuta trabajo en una transacción (escritura) o lectura del comercio. */
export interface PendingSalesUnitOfWork {
  transaction: <T>(work: (tx: TransactionPort) => Promise<T>) => Promise<T>
  read: <T>(work: (tx: TransactionPort) => Promise<T>) => Promise<T>
}

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString())
const text = (value: unknown): string | null => (value == null ? null : String(value))
const toSale = (row: Row): PendingSale => ({
  id: String(row.id),
  idStore: String(row.idStore),
  ticket: String(row.ticket),
  status: String(row.status) as PendingSaleStatus,
  reference: text(row.reference),
  customerName: text(row.customerName),
  customerPhone: text(row.customerPhone),
  customerDocument: text(row.customerDocument),
  itemsSummary: String(row.itemsSummary ?? ''),
  itemCount: Number(row.itemCount ?? 0),
  total: String(row.total),
  snapshot: String(row.snapshot),
  version: Number(row.version),
  createdBy: String(row.createdBy),
  updatedBy: String(row.updatedBy),
  claimedBy: text(row.claimedBy),
  saleReference: text(row.saleReference),
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  completedAt: row.completedAt == null ? null : iso(row.completedAt)
})
const COLUMNS = '"id","idStore","ticket","status","reference","customerName","customerPhone","customerDocument","itemsSummary","itemCount","total","snapshot","version","createdBy","updatedBy","claimedBy","saleReference","createdAt","updatedAt","completedAt"'
const findById = async (tx: TransactionPort, id: string): Promise<PendingSale | null> => {
  const [row] = await tx.query<Row>(`SELECT ${COLUMNS} FROM ${tx.table('pending_sales')} WHERE "id"=:id`, { id })

  return row ? toSale(row) : null
}
const mustFind = async (tx: TransactionPort, id: string): Promise<PendingSale> => {
  const sale = await findById(tx, id)

  if (!sale) throw new PendingSaleError('NOT_FOUND', 'La orden en espera no existe.')

  return sale
}
/**
 * Bloquea la fila antes de leerla (mismo patrón que `lockSession` de mesas): en Postgres el
 * UPDATE neutro toma el bloqueo de fila y la lectura siguiente ve el último commit; en SQLite las
 * transacciones IMMEDIATE ya serializan escritores. Así nada (reservas incluidas) se decide sobre
 * una versión que otro dispositivo ya cambió.
 */
const lockById = async (tx: TransactionPort, id: string): Promise<PendingSale | null> => {
  await tx.exec(`UPDATE ${tx.table('pending_sales')} SET "version"="version" WHERE "id"=:id`, { id })

  return await findById(tx, id)
}
const mustLock = async (tx: TransactionPort, id: string): Promise<PendingSale> => {
  const sale = await lockById(tx, id)

  if (!sale) throw new PendingSaleError('NOT_FOUND', 'La orden en espera no existe.')

  return sale
}
/**
 * UPDATE con control de versión. Si otro dispositivo escribió primero, la
 * versión ya no coincide y se informa un conflicto en vez de pisar datos.
 */
const updateVersioned = async (
  tx: TransactionPort,
  sale: PendingSale,
  sets: Record<string, unknown>
): Promise<PendingSale> => {
  const keys = Object.keys(sets)
  const assignments = keys.map(key => `"${key}"=:${key}`).join(',')

  await tx.exec(
    `UPDATE ${tx.table('pending_sales')} SET ${assignments},"version"="version"+1 WHERE "id"=:id AND "version"=:expectedVersion`,
    { ...sets, id: sale.id, expectedVersion: sale.version }
  )
  const updated = await mustFind(tx, sale.id)
  // `exec` no da filas afectadas: v+1 solo no basta (un ganador concurrente también deja v+1),
  // así que además se exige el marcador escrito por ESTA operación (autor + instante).
  const marker = sets.updatedAt instanceof Date ? sets.updatedAt.toISOString() : null

  if (updated.version !== sale.version + 1 || (sets.updatedBy != null && updated.updatedBy !== sets.updatedBy) ||
    (marker != null && updated.updatedAt !== marker)) {
    throw new PendingSaleError('CONFLICT', 'La orden cambió en otro dispositivo. Actualiza la lista e intenta de nuevo.')
  }

  return updated
}
/** La orden ya la cobró otra venta: se devuelve cuál, para que nadie la cobre dos veces. */
const alreadyCharged = (sale: PendingSale): PendingSaleError =>
  new PendingSaleError('ALREADY_CHARGED', `La orden ${sale.ticket} ya se cobró${sale.saleReference ? ` con la venta ${sale.saleReference}` : ''}: no se registró otra venta.`, sale.saleReference)
/** Las reservas de la lista de espera no pertenecen a una mesa. */
const WAITLIST_TABLE = 'POS_WAITLIST'
/** Lo que un carrito ya guardado pidió de cada producto y con qué origen. Uno ilegible no aporta elecciones. */
const orderedOrigins = (snapshot: string): Array<{ pId: string, quantity: number, stockOrigin: string | null }> => {
  try {
    return reservationLines(snapshot).map(({ pId, quantity, stockOrigin }) => ({ pId, quantity, stockOrigin: stockOrigin ?? null }))
  } catch { return [] }
}
/**
 * Aparta en inventario lo que trae el carrito. Libera primero lo apartado
 * antes (un nuevo guardado reemplaza la reserva, conservando lo que `previous`
 * ya tenía asignado de lotes vencidos o movidos por una merma) y valida contra lo
 * disponible (stock − otras reservas). Lanza INSUFFICIENT_STOCK si no alcanza.
 */
const reserveStock = async (tx: TransactionPort, storeId: string, sale: { id: string, snapshot: string }, actorId: string, previous: string | null = null): Promise<void> => {
  const ledger = new InventoryLedger(tx, storeId)

  if (previous === null) await ledger.releaseSession(sale.id)
  else await ledger.releaseForReplace(sale.id, orderedOrigins(previous))
  try {
    // Un plato con receta aparta sus insumos: es lo que descuenta su venta (igual que en las mesas).
    const lines = await expandRecipeLines(storeId, tx, reservationLines(sale.snapshot).map(line => ({ itemId: randomUUID(), ...line })))

    await ledger.reserve({
      sessionId: sale.id,
      tableId: WAITLIST_TABLE,
      actorId,
      sourceType: 'PENDING_SALE_LINE',
      lines
    })
  } catch (error) {
    if (error instanceof InventoryUnavailableError || error instanceof InventoryLotError) throw new PendingSaleError('INSUFFICIENT_STOCK', error.message)
    throw error
  }
}

/** Casos de uso de la lista de espera de un comercio. */
export class PendingSalesService {
  constructor (
    private readonly storeId: string,
    private readonly uow: PendingSalesUnitOfWork,
    private readonly clock: () => Date = () => new Date(),
    /** Visibility policy of the caller (GraphQL). Omitted = internal caller: unrestricted. */
    private readonly viewer?: { id: string, scope: 'ALL' | 'OWN' },
    /** Subscription verdicts (new sale / open order), evaluated before the transaction. Absent = never restricts. */
    private readonly licenseGate?: () => Promise<{ newSale: string | null, openOrder: (openedAt: Date) => string | null }>,
    /** El cliente está pagando la orden con el QR del comercio. */
    private readonly isBeingCharged: (id: string, tx: TransactionPort) => Promise<boolean> = async () => false
  ) {}

  /** Con la orden ya bloqueada: un cobro no puede abrirse entre esta comprobación y el cambio. */
  private async assertNotCharging (tx: TransactionPort, id: string): Promise<void> {
    if (await this.isBeingCharged(id, tx)) throw new PendingSaleError('CHARGING', 'Esta cuenta tiene un cobro con QR abierto. Termínalo o elige «Cobrar de otra forma» antes de cambiarla.')
  }

  /** Bloquea la orden dentro de la transacción de quien la va a cobrar. */
  static async lock (tx: TransactionPort, id: string): Promise<PendingSale | null> { return await lockById(tx, id) }

  /** OWN scope only reaches orders the viewer parked or has taken (anti-IDOR on every write). */
  private assertVisible (sale: PendingSale | null): void {
    if (sale && this.viewer?.scope === 'OWN' && !handlesWaitlistOrder(sale, this.viewer.id)) {
      throw new PendingSaleError('FORBIDDEN', 'Esta orden la atiende otro empleado')
    }
  }

  /** Órdenes por estado (por defecto, las activas), más recientes primero. */
  async list (input: { statuses?: PendingSaleStatus[] | null, search?: string | null, limit?: number | null } = {}): Promise<PendingSale[]> {
    const statuses = (input.statuses?.length ? input.statuses : ACTIVE_STATUSES)
      .filter(status => ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(status))
    const limit = Math.min(200, Math.max(1, Number(input.limit) || 100))
    const search = String(input.search ?? '').trim().toLowerCase().slice(0, 80)

    return await this.uow.read(async tx => {
      const params: Row = { limit }
      const statusList = statuses.map((status, index) => {
        params[`s${index}`] = status

        return `:s${index}`
      }).join(',')
      let where = `"status" IN (${statusList})`

      if (this.viewer?.scope === 'OWN') {
        params.viewer = this.viewer.id
        where += ' AND ("createdBy"=:viewer OR "claimedBy"=:viewer)'
      }
      if (search) {
        params.search = `%${search}%`
        where += ' AND (LOWER("ticket") LIKE :search OR LOWER(COALESCE("reference",\'\')) LIKE :search' +
          ' OR LOWER(COALESCE("customerName",\'\')) LIKE :search OR LOWER(COALESCE("customerPhone",\'\')) LIKE :search' +
          ' OR LOWER(COALESCE("customerDocument",\'\')) LIKE :search OR LOWER("itemsSummary") LIKE :search)'
      }
      const rows = await tx.query<Row>(
        `SELECT ${COLUMNS} FROM ${tx.table('pending_sales')} WHERE ${where} ORDER BY "createdAt" ASC LIMIT :limit`,
        params
      )

      return rows.map(toSale)
    })
  }

  /**
   * Guarda (upsert por id) el carrito en espera. Si la orden estaba en curso,
   * vuelve a PENDING con el carrito actualizado.
   */
  async save (raw: SavePendingSaleInput, actorId: string): Promise<PendingSale> {
    const input = normalizeSaveInput(raw)
    const now = this.clock()
    // Evaluated before the transaction (no extra I/O while the tenant lock is held). Creating is a new sale (the id
    // comes from the client, so its presence proves nothing); editing an existing order only within the grace.
    const license = this.licenseGate ? await this.licenseGate() : null

    return await this.uow.transaction(async tx => {
      const existing = await lockById(tx, input.id)

      this.assertVisible(existing)
      if (existing) {
        assertWritable(existing, actorId, now.getTime())
        const denied = license?.newSale ? license.openOrder(new Date(existing.createdAt)) : null

        if (denied) throw new PendingSaleError('LICENSE_REQUIRED', denied)
        // Dos empleados editando la misma orden: no se pisa en silencio.
        if (raw.expectedVersion != null && Number(raw.expectedVersion) !== existing.version) {
          throw new PendingSaleError('CONFLICT', `La orden ${existing.ticket} cambió en otro dispositivo. Revisa los cambios antes de guardar.`)
        }
        await this.assertNotCharging(tx, existing.id)
        await reserveStock(tx, this.storeId, input, actorId, existing.snapshot)

        return await updateVersioned(tx, existing, {
          status: 'PENDING',
          reference: input.reference,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          customerDocument: input.customerDocument,
          itemsSummary: input.itemsSummary,
          itemCount: input.itemCount,
          total: input.total,
          snapshot: input.snapshot,
          claimedBy: null,
          updatedBy: actorId,
          updatedAt: now
        })
      }

      if (license?.newSale) throw new PendingSaleError('LICENSE_REQUIRED', license.newSale)
      const [duplicate] = await tx.query<Row>(
        `SELECT "id" FROM ${tx.table('pending_sales')} WHERE "ticket"=:ticket`, { ticket: input.ticket })

      if (duplicate) throw new PendingSaleError('CONFLICT', 'Ya existe una orden con ese ticket. Intenta de nuevo.')

      await reserveStock(tx, this.storeId, input, actorId)
      await tx.exec(
        `INSERT INTO ${tx.table('pending_sales')} (${COLUMNS}) VALUES (:id,:idStore,:ticket,'PENDING',:reference,:customerName,:customerPhone,:customerDocument,:itemsSummary,:itemCount,:total,:snapshot,1,:actor,:actor,NULL,NULL,:now,:now,NULL)`,
        { ...input, idStore: this.storeId, actor: actorId, now }
      )

      return await mustFind(tx, input.id)
    })
  }

  /** Retoma la orden: la marca IN_PROGRESS a nombre del cajero (atómico). */
  async claim (id: string, actorId: string): Promise<PendingSale> {
    const now = this.clock()

    return await this.uow.transaction(async tx => {
      const sale = await mustLock(tx, id)

      this.assertVisible(sale)
      if (sale.status === 'IN_PROGRESS' && sale.claimedBy === actorId) return sale
      assertWritable(sale, actorId, now.getTime())
      if (!canClaim(sale, actorId, now.getTime())) {
        throw new PendingSaleError('LOCKED', `La orden ${sale.ticket} está siendo atendida en otro dispositivo.`)
      }
      await this.assertNotCharging(tx, sale.id)

      // La reserva acompaña a la orden mientras se atiende: otro cajero no puede
      // vender esas unidades. Al cobrar, `complete` la consume antes de descontar;
      // al descartarla se libera; al devolverla a la espera se ajusta (save).
      return await updateVersioned(tx, sale, { status: 'IN_PROGRESS', claimedBy: actorId, updatedBy: actorId, updatedAt: now })
    })
  }

  /** Cancela (PENDING/IN_PROGRESS → CANCELLED) o libera (IN_PROGRESS → PENDING). */
  async setStatus (id: string, status: 'CANCELLED' | 'PENDING', actorId: string): Promise<PendingSale> {
    if (status !== 'CANCELLED' && status !== 'PENDING') {
      throw new PendingSaleError('INVALID_INPUT', 'El estado solicitado no es válido.')
    }
    const now = this.clock()

    return await this.uow.transaction(async tx => {
      const sale = await mustLock(tx, id)

      this.assertVisible(sale)
      // Repetir una cancelación (respuesta perdida) no es un error: ya quedó cancelada.
      if (status === 'CANCELLED' && sale.status === 'CANCELLED') return sale
      assertWritable(sale, actorId, now.getTime())
      if (sale.status === status) return sale
      await this.assertNotCharging(tx, sale.id)
      // Cancelar devuelve al inventario lo apartado; liberar (PENDING) lo conserva.
      if (status === 'CANCELLED') await new InventoryLedger(tx, this.storeId).releaseSession(sale.id)

      return await updateVersioned(tx, sale, { status, claimedBy: null, updatedBy: actorId, updatedAt: now })
    })
  }

  /** Cambia solo la referencia visible ("Mesa 12", "cliente vuelve"). */
  async setReference (id: string, reference: string | null, actorId: string, expectedVersion?: number | null): Promise<PendingSale> {
    const value = reference == null ? null : String(reference).trim().slice(0, MAX_REFERENCE_LENGTH) || null
    const now = this.clock()

    return await this.uow.transaction(async tx => {
      const sale = await mustLock(tx, id)

      this.assertVisible(sale)
      assertWritable(sale, actorId, now.getTime())
      if (sale.reference === value) return sale
      if (expectedVersion != null && Number(expectedVersion) !== sale.version) {
        throw new PendingSaleError('CONFLICT', `La orden ${sale.ticket} cambió en otro dispositivo. Revisa la referencia antes de cambiarla.`)
      }
      await this.assertNotCharging(tx, sale.id)

      return await updateVersioned(tx, sale, { reference: value, updatedBy: actorId, updatedAt: now })
    })
  }

  /** Elimina la orden. No se permite si otro cajero la tiene en curso. */
  async remove (id: string, actorId: string): Promise<boolean> {
    const now = this.clock()

    return await this.uow.transaction(async tx => {
      const sale = await lockById(tx, id)

      this.assertVisible(sale)
      if (!sale) return true
      // Una orden cobrada es evidencia de la venta (y la usa el reintento idempotente de `complete`).
      if (sale.status === 'COMPLETED') throw new PendingSaleError('CLOSED', `La orden ${sale.ticket} ya fue cobrada: no se puede eliminar.`)
      if (sale.status === 'IN_PROGRESS' && !canClaim(sale, actorId, now.getTime())) {
        throw new PendingSaleError('LOCKED', `La orden ${sale.ticket} está siendo atendida en otro dispositivo.`)
      }
      await this.assertNotCharging(tx, id)
      await new InventoryLedger(tx, this.storeId).releaseSession(id)
      await tx.exec(`DELETE FROM ${tx.table('pending_sales')} WHERE "id"=:id AND "status"<>'COMPLETED'`, { id })
      if (await findById(tx, id)) throw new PendingSaleError('CLOSED', `La orden ${sale.ticket} ya fue cobrada: no se puede eliminar.`)

      return true
    })
  }

  /**
   * Marca la orden como cobrada DENTRO de la transacción de la venta y consume
   * su reserva. Debe correr ANTES de que la venta descuente stock: así la venta
   * no compite con lo que su propia orden tenía apartado.
   * Compare-and-set: el UPDATE solo aplica si la orden sigue activa y luego se
   * relee; si no quedó COMPLETED con ESTA referencia, lanza un error definitivo
   * que aborta la venta (dos cajeros no cobran la misma orden). Un reintento de
   * la misma venta (misma referencia) es idempotente. Orden inexistente →
   * NOT_FOUND; cobrada por otra venta → ALREADY_CHARGED (con su referencia); cancelada → CLOSED. Con
   * alcance OWN aborta (FORBIDDEN) cuando la orden la atiende otro empleado. `expectedVersion` (opcional)
   * es la versión que leyó el POS: si otro equipo la cambió después → CONFLICT, no se cobra un carrito viejo.
   */
  static async complete (tx: TransactionPort, input: { id: string, storeId: string, saleReference: string, actorId: string, expectedVersion?: number | null, now?: Date, scope?: 'ALL' | 'OWN' }): Promise<{ discountSavedBy: string | null, openedAt: string }> {
    const sale = await lockById(tx, input.id)

    if (!sale) throw new PendingSaleError('NOT_FOUND', 'La orden en espera no existe: la venta no se registró.')
    // D-12 (R2): quien guardó el carrito con la cortesía o el descuento (guardarlo ya exige el permiso).
    const saved = snapshotDiscount(sale.snapshot)
    const discountSavedBy = saved.hasFree || saved.discount ? sale.updatedBy : null

    if (sale.status === 'COMPLETED' && sale.saleReference === input.saleReference) return { discountSavedBy, openedAt: sale.createdAt }
    if (sale.status === 'COMPLETED') throw alreadyCharged(sale)
    if (!ACTIVE_STATUSES.includes(sale.status)) {
      throw new PendingSaleError('CLOSED', `La orden ${sale.ticket} fue cancelada: la venta no se registró.`)
    }
    // OWN scope cannot charge another employee's order (its reservation is consumed by this sale).
    if (input.scope === 'OWN' && !handlesWaitlistOrder(sale, input.actorId)) {
      throw new PendingSaleError('FORBIDDEN', 'Esta orden la atiende otro empleado')
    }
    if (input.expectedVersion != null && Number(input.expectedVersion) !== sale.version) {
      throw new PendingSaleError('CONFLICT', `La orden ${sale.ticket} cambió en otro equipo después de que la abriste: la venta no se registró. Actualízala antes de cobrar.`)
    }
    const now = input.now ?? new Date()

    await tx.exec(
      `UPDATE ${tx.table('pending_sales')} SET "status"='COMPLETED',"saleReference"=:saleReference,"claimedBy"=NULL,"updatedBy"=:actorId,"updatedAt"=:now,"completedAt"=:now,"version"="version"+1 WHERE "id"=:id AND "status" IN ('PENDING','IN_PROGRESS')`,
      { id: input.id, saleReference: input.saleReference, actorId: input.actorId, now }
    )
    // `exec` no devuelve filas afectadas: se relee dentro de la misma transacción.
    const after = await findById(tx, input.id)

    if (after?.status === 'COMPLETED' && after.saleReference !== input.saleReference) throw alreadyCharged(after)
    if (after?.status !== 'COMPLETED') {
      throw new PendingSaleError('CLOSED', `La orden ${sale.ticket} ya no está activa: la venta no se registró.`)
    }
    await new InventoryLedger(tx, input.storeId).consumeSession(sale.id, orderedOrigins(sale.snapshot))

    // `openedAt`: the license grace for charging the order is measured from its creation.
    return { discountSavedBy, openedAt: sale.createdAt }
  }
}
