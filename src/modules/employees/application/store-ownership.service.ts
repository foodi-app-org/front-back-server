import { type StoreMembership,SUPERADMIN_ROLE } from '../../../shared/infrastructure/authorization/access-resolver'
import { models } from '../../../shared/infrastructure/db/sequelize/orm/models'
import connect from '../../../shared/infrastructure/db/sequelize/sequelize.connect'
import type { AccessEventsPort } from '../../../shared/infrastructure/realtime/access-events'
import { getTenantName } from '../../../shared/utils/tenant.utils'
import type { SecurityAuditPort } from '../../auth/domain/ports/security-audit.port'
import { EmployeeError } from '../domain/errors/employee.error'
import { EmployeeStatus, SequelizeEmployeeModel } from '../infrastructure/db/sequelize/models/sequelize-employee.model'
import { SequelizeStoreMembershipModel } from '../infrastructure/db/sequelize/models/sequelize-store-membership.model'

/** Fresh proof of the CURRENT owner (password or Google ID token). */
export interface OwnerProof {
  password?: string | null
  idToken?: string | null
}

export interface TransferOwnershipInput extends OwnerProof {
  /** Employee (ACTIVE, with an account) who becomes the new owner. */
  eId: string
  /**
   * Role the previous owner keeps as an employee of the store.
   * null/empty: the previous owner loses access to the store.
   */
  previousOwnerRole?: string | null
  /** The store name typed by the owner, to avoid transferring by mistake. */
  confirmStoreName: string
}

export interface TransferOwnershipResult {
  success: boolean
  idStore: string
  newOwner: { userId: string, name: string, email: string }
  previousOwnerKeepsAccess: boolean
}

interface Deps {
  access: StoreMembership
  /** Throws when the proof does not belong to `userId`. */
  proveOwner: (userId: string, proof: OwnerProof) => Promise<void>
  events?: AccessEventsPort
  audit?: SecurityAuditPort
  now?: () => Date
}

interface UserRow { id: string, name: string | null, email: string, idStore?: string | null }
interface RoleRow { idRole: string, name: string, state: number }

const normalized = (value: unknown): string => String(value ?? '').trim().toLowerCase()

/**
 * Transfers the ownership of the ACTIVE store to one of its active employees.
 *
 * Ownership lives in `public.stores.id`; the owner also has an employee row
 * with the SUPERADMIN role (reserved: a SUPERADMIN who is not the owner gets
 * no access). Everything changes in ONE transaction:
 *  1. stores.id / emailStore → new owner;
 *  2. users.idStore → the new owner's home store (cleared for the previous);
 *  3. employee rows: the new owner gets SUPERADMIN; the previous owner either
 *     keeps a chosen (non-SUPERADMIN) role or loses access;
 *  4. public "my stores" index for both.
 *
 * Safety: only the current owner, re-authenticated (password or Google), who
 * types the store name. The new owner must be an ACTIVE employee with an
 * account and must not own another store (one owned store per account).
 */
export class StoreOwnershipService {
  constructor (private readonly deps: Deps) {}

  private now (): Date {
    return this.deps.now?.() ?? new Date()
  }

  async transfer (input: TransferOwnershipInput): Promise<TransferOwnershipResult> {
    const { access } = this.deps
    const idStore = access.idStore

    if (!access.isOwner) {
      throw new EmployeeError('FORBIDDEN', 'Solo el propietario puede transferir el comercio.')
    }

    const store = await models.Store.schema('public').findOne({
      attributes: ['idStore', 'id', 'storeName'], where: { idStore }, raw: true
    }) as { idStore: string, id: string, storeName: string } | null

    if (!store || store.id !== access.userId) {
      throw new EmployeeError('FORBIDDEN', 'Solo el propietario puede transferir el comercio.')
    }

    if (normalized(input.confirmStoreName) !== normalized(store.storeName)) {
      throw new EmployeeError('BAD_USER_INPUT', `Escribe el nombre exacto del comercio ("${store.storeName}") para confirmar.`)
    }

    if (!input.password && !input.idToken) {
      throw new EmployeeError('INVALID_CREDENTIALS', 'Confirma tu identidad con tu contraseña o con Google.')
    }
    try {
      await this.deps.proveOwner(access.userId, { password: input.password ?? null, idToken: input.idToken ?? null })
    } catch {
      throw new EmployeeError('INVALID_CREDENTIALS', 'No pudimos confirmar tu identidad. Revisa tu contraseña o usa tu cuenta de Google.')
    }

    const tenant = getTenantName(idStore)
    const employees = SequelizeEmployeeModel.schema(tenant)
    const target = await employees.findOne({ where: { eId: input.eId, idStore } })

    if (
      !target ||
      target.status !== EmployeeStatus.ACTIVE ||
      Number(target.eState) !== 1 ||
      !target.idUser
    ) {
      throw new EmployeeError('BAD_USER_INPUT', 'El nuevo propietario debe ser un empleado activo con cuenta.')
    }
    if (target.idUser === access.userId) {
      throw new EmployeeError('BAD_USER_INPUT', 'Ya eres el propietario de este comercio.')
    }

    const users = models.User.schema('public')
    const newOwner = await users.findOne({ where: { id: target.idUser }, raw: true }) as UserRow | null
    const previousOwner = await users.findOne({ where: { id: access.userId }, raw: true }) as UserRow | null

    if (!newOwner || !previousOwner) {
      throw new EmployeeError('BAD_USER_INPUT', 'No encontramos la cuenta del nuevo propietario.')
    }

    const ownsAnother = await models.Store.schema('public').count({ where: { id: newOwner.id } })

    if (ownsAnother > 0) {
      throw new EmployeeError('BAD_USER_INPUT', 'Esa persona ya es propietaria de otro comercio. Cada cuenta puede ser dueña de un solo comercio.')
    }

    const roles = models.Role.schema(tenant)
    const superadmin = await roles.findOne({ where: { name: SUPERADMIN_ROLE }, raw: true }) as RoleRow | null
    const keepRoleId = String(input.previousOwnerRole ?? '').trim()
    let keepRole: RoleRow | null = null

    if (keepRoleId) {
      keepRole = await roles.findOne({ where: { idRole: keepRoleId, state: 1 }, raw: true }) as RoleRow | null
      if (!keepRole || keepRole.name.trim().toUpperCase() === SUPERADMIN_ROLE) {
        throw new EmployeeError('ROLE_NOT_ASSIGNABLE', 'Elige un rol activo (que no sea SUPERADMIN) para quedarte como empleado, o quédate sin acceso.')
      }
    }

    const now = this.now()
    const previousRow = await employees.findOne({ where: { idUser: previousOwner.id, idStore }, order: [['updatedAt', 'DESC']] })
    const index = SequelizeStoreMembershipModel.schema('public')

    await connect().transaction(async transaction => {
      await models.Store.schema('public').update(
        { id: newOwner.id, emailStore: newOwner.email },
        { where: { idStore, id: previousOwner.id }, transaction }
      )

      await users.update({ idStore }, { where: { id: newOwner.id }, transaction })
      if (previousOwner.idStore === idStore) {
        await users.update({ idStore: null } as never, { where: { id: previousOwner.id }, transaction })
      }

      await target.update({ idRole: superadmin?.idRole ?? target.idRole }, { transaction })

      let previousEId: string | null = previousRow?.eId ?? null

      if (keepRole) {
        if (previousRow) {
          await previousRow.update({ idRole: keepRole.idRole, status: EmployeeStatus.ACTIVE, eState: 1 }, { transaction })
        } else {
          const created = await employees.create({
            idStore,
            idUser: previousOwner.id,
            name: previousOwner.name ?? previousOwner.email,
            eEmail: previousOwner.email,
            idRole: keepRole.idRole,
            status: EmployeeStatus.ACTIVE,
            eState: 1,
            acceptedAt: now,
            invitedBy: newOwner.id
          }, { transaction })

          previousEId = created.eId
        }
      } else if (previousRow) {
        await previousRow.update({ status: EmployeeStatus.REVOKED, eState: 0 }, { transaction })
      }

      await upsertIndex(index, newOwner.id, idStore, target.eId, EmployeeStatus.ACTIVE, transaction)
      if (previousEId) {
        await upsertIndex(index, previousOwner.id, idStore, previousEId, keepRole ? EmployeeStatus.ACTIVE : EmployeeStatus.REVOKED, transaction)
      } else {
        await index.destroy({ where: { userId: previousOwner.id, idStore }, transaction })
      }
    })

    // Real time: both sessions reload their permissions (or leave the store).
    await this.deps.events?.publish({ userId: newOwner.id, idStore, kind: 'CHANGED', reason: 'OWNERSHIP_TRANSFERRED' }).catch(() => undefined)
    await this.deps.events?.publish({
      userId: previousOwner.id, idStore, kind: keepRole ? 'CHANGED' : 'REVOKED', reason: 'OWNERSHIP_TRANSFERRED'
    }).catch(() => undefined)

    await this.deps.audit?.record({
      type: 'STORE_OWNERSHIP_TRANSFERRED',
      userId: newOwner.id,
      actorId: previousOwner.id,
      idStore,
      metadata: { eId: target.eId, employeeName: newOwner.name ?? null, employeeEmail: newOwner.email, previousOwnerKeepsAccess: Boolean(keepRole), previousOwnerRole: keepRole?.name ?? null }
    })

    return {
      success: true,
      idStore,
      newOwner: { userId: newOwner.id, name: newOwner.name ?? '', email: newOwner.email },
      previousOwnerKeepsAccess: Boolean(keepRole)
    }
  }
}

const upsertIndex = async (
  index: typeof SequelizeStoreMembershipModel,
  userId: string,
  idStore: string,
  eId: string,
  status: EmployeeStatus,
  transaction: unknown
): Promise<void> => {
  const existing = await index.findOne({ where: { userId, idStore }, transaction: transaction as never })

  if (existing) {
    await existing.update({ status, eId }, { transaction: transaction as never })
  } else {
    await index.create({ userId, idStore, eId, status }, { transaction: transaction as never })
  }
}
