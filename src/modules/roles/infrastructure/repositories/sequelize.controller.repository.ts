import { SequelizeCashRepository } from '../../../cash_management/infrastructure/repositories/sequelize-cash.repository'
import { hasPermission, normalizePermissionMap } from '@shared/infrastructure/authorization/permission-catalog'
import {
  col,
  fn,
  Op,
  Transaction,
  UniqueConstraintError,
  where
} from 'sequelize'

import connect from '../../../../shared/infrastructure/db/sequelize/sequelize.connect'
import { models } from '../../../../shared/infrastructure/db/sequelize/orm/models'

import {
  isSuperAdminRole,
  NewRole,
  PermissionAction,
  Role,
  RoleChanges,
  RolePermissions,
  RolePriority,
  StateRole
} from '../../domain/entities/roles.entity'

import { RoleError } from '../../domain/errors/roles.error'
import { IRoleRepository } from '../../domain/repositories/roles.repository'
import { SequelizeRoleModel } from '../db/sequelize/models/sequelize-roles.model'

const ALLOWED_PERMISSIONS = new Set<string>(
  Object.values(PermissionAction)
)

const RESERVED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

/**
 * Sequelize implementation of the role repository.
 *
 * Every instance is scoped to a specific tenant and store.
 */
export class SequelizeRolesRepository implements IRoleRepository {
  private readonly sequelize = connect()

  constructor(
    private readonly tenant: string,
    private readonly idStore: string
  ) {
    if (!tenant?.trim() || !idStore?.trim()) {
      throw new RoleError(
        'ROLE_INVALID_TENANT',
        'El contexto del comercio es obligatorio.'
      )
    }
  }

  /**
   * Returns the Sequelize model scoped to the tenant.
   */
  private get model() {
    return models.Role.schema(this.tenant)
  }

  /**
   * Normalizes persisted permissions.
   *
   * Supports JSON objects and legacy serialized JSON strings.
   */
  private parsePermissions(value: unknown): RolePermissions {
    let parsed = value

    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        return {}
      }
    }

    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed)
    ) {
      return {}
    }

    const entries: Array<[string, PermissionAction[]]> = []

    for (const [module, actions] of Object.entries(parsed)) {
      const moduleName = module.trim().toLowerCase()

      if (
        !moduleName ||
        RESERVED_KEYS.has(moduleName) ||
        !Array.isArray(actions)
      ) {
        continue
      }

      const permissions = actions.filter(
        (action): action is PermissionAction => {
          return (
            typeof action === 'string' &&
            ALLOWED_PERMISSIONS.has(action)
          )
        }
      )

      entries.push([
        moduleName,
        [...new Set(permissions)]
      ])
    }

    return Object.fromEntries(entries)
  }

  /**
   * Converts a Sequelize model into a domain entity.
   */
  private toRole(model: SequelizeRoleModel): Role {
    return new Role(
      model.idRole,
      model.idStore,
      model.priority ?? null,
      model.name,
      model.description ?? null,
      model.state,
      this.parsePermissions(model.permissions),
      model.createdAt,
      model.updatedAt
    )
  }

  /**
   * Prevents changes to protected system roles.
   */
  private assertMutable(role: SequelizeRoleModel): void {
    if (isSuperAdminRole(role.name)) {
      throw new RoleError(
        'ROLE_PROTECTED',
        'El rol SUPERADMIN está protegido.',
        {
          idRole: role.idRole
        }
      )
    }
  }

  /**
   * Ensures a role is active before modifying it.
   */
  private assertActive(role: SequelizeRoleModel): void {
    if (role.state !== StateRole.ACTIVE) {
      throw new RoleError(
        'ROLE_INACTIVE',
        'El rol se encuentra inactivo.',
        {
          idRole: role.idRole
        }
      )
    }
  }

  /**
   * Finds and locks a role inside a transaction.
   */
  private async findLockedRole(
    idRole: string,
    transaction: Transaction
  ): Promise<SequelizeRoleModel> {
    const role = await this.model.findOne({
      where: {
        idRole,
        idStore: this.idStore
      },
      transaction,
      lock: transaction.LOCK.UPDATE
    })

    if (!role) {
      throw new RoleError(
        'ROLE_NOT_FOUND',
        'El rol solicitado no existe.',
        {
          idRole
        }
      )
    }

    return role
  }

  /**
   * Finds and locks multiple roles inside a transaction.
   */
  private async findLockedRoles(
    roleIds: string[],
    transaction: Transaction
  ): Promise<SequelizeRoleModel[]> {
    const uniqueIds = [...new Set(roleIds)]

    const roles = await this.model.findAll({
      where: {
        idRole: {
          [Op.in]: uniqueIds
        },
        idStore: this.idStore
      },
      order: [['idRole', 'ASC']],
      transaction,
      lock: transaction.LOCK.UPDATE
    })

    if (roles.length !== uniqueIds.length) {
      throw new RoleError(
        'ROLE_NOT_FOUND',
        'Uno o más roles no existen en este comercio.'
      )
    }

    return roles
  }

  /**
   * Converts unique constraint violations into domain errors.
   */
  private handleWriteError(error: unknown): never {
    if (error instanceof UniqueConstraintError) {
      throw new RoleError(
        'ROLE_NAME_ALREADY_EXISTS',
        'Ya existe un rol con este nombre.'
      )
    }

    throw error
  }

  /**
   * Creates a new custom role.
   */
  async create(data: NewRole): Promise<Role> {
    try {
      if (isSuperAdminRole(data.name)) {
        throw new RoleError(
          'ROLE_PROTECTED',
          'SUPERADMIN es un nombre reservado.'
        )
      }

      const created = await this.model.create({
        ...data,
        idStore: this.idStore,
        description: data.description ?? undefined,
        priority: data.priority ?? undefined,
        state: StateRole.ACTIVE
      })

      return this.toRole(created)
    } catch (error: unknown) {
      return this.handleWriteError(error)
    }
  }

  /**
   * Finds a role by its unique identifier.
   */
  async findById(idRole: string): Promise<Role | null> {
    const role = await this.model.findOne({
      where: {
        idRole,
        idStore: this.idStore
      }
    })

    return role
      ? this.toRole(role)
      : null
  }

  /**
   * Finds a role by name, regardless of its state.
   *
   * Uses case-insensitive comparison.
   */
  async findByName(name: string): Promise<Role | null> {
    const role = await this.model.findOne({
      where: {
        idStore: this.idStore,
        [Op.and]: [
          where(
            fn('LOWER', col('name')),
            name.trim().toLowerCase()
          )
        ]
      }
    })

    return role
      ? this.toRole(role)
      : null
  }

  /**
   * Retrieves all roles belonging to the current store.
   *
   * Inactive roles are excluded by default.
   */
  async findAll(includeInactive = false): Promise<Role[]> {
    const roles = await this.model.findAll({
      where: {
        idStore: this.idStore,
        ...(
          includeInactive
            ? {}
            : {
                state: StateRole.ACTIVE
              }
        )
      }
    })

    return roles
      .map(role => this.toRole(role))
      .sort((a, b) => {
        const priorityA =
          a.priority ?? Number.MAX_SAFE_INTEGER

        const priorityB =
          b.priority ?? Number.MAX_SAFE_INTEGER

        if (priorityA !== priorityB) {
          return priorityA - priorityB
        }

        const nameComparison = a.name.localeCompare(
          b.name,
          'es',
          {
            sensitivity: 'base',
            numeric: true
          }
        )

        return (
          nameComparison ||
          a.idRole.localeCompare(b.idRole)
        )
      })
  }

  /**
   * Calculates the next available default priority.
   *
   * Priority 1 is reserved for SUPERADMIN.
   */
  async getNextPriority(): Promise<number> {
    const maxPriority = await this.model.max('priority', {
      where: {
        idStore: this.idStore,
        state: StateRole.ACTIVE
      }
    })

    const priority = Math.max(
      1,
      Number(maxPriority) || 0
    ) + 1

    if (priority > 2147483647) {
      throw new RoleError(
        'ROLE_INVALID_PRIORITY',
        'Se alcanzó el límite de prioridades disponibles.'
      )
    }

    return priority
  }

  private async requireClosedCashShifts(idRole: string, transaction: Transaction): Promise<void> {
    const cash = new SequelizeCashRepository(this.idStore, this.sequelize)
    if (await cash.roleHasOperationalShift(idRole, transaction)) {
      throw new RoleError('CASH_SHIFT_ACTIVE', 'Completa el cierre de los turnos de caja de este rol antes de quitarle acceso a caja.')
    }
  }

  /**
   * Updates the information of an existing custom role.
   */
  async update(
    idRole: string,
    changes: RoleChanges
  ): Promise<Role> {
    try {
      return await this.sequelize.transaction(
        async transaction => {
          const role = await this.findLockedRole(
            idRole,
            transaction
          )

          this.assertMutable(role)
          this.assertActive(role)

          if (
            changes.name !== undefined &&
            isSuperAdminRole(changes.name)
          ) {
            throw new RoleError(
              'ROLE_PROTECTED',
              'SUPERADMIN es un nombre reservado.'
            )
          }

          if (Object.keys(changes).length === 0) {
            return this.toRole(role)
          }

          if (changes.permissions !== undefined) {
            const permissions = normalizePermissionMap(changes.permissions)
            const creates = hasPermission(permissions, 'finance', 'create')
            const canClose = creates || hasPermission(permissions, 'finance', 'update')
            const canRead = creates || hasPermission(permissions, 'finance', 'read') || hasPermission(permissions, 'orders', 'create')
            if (!canClose || !canRead) await this.requireClosedCashShifts(idRole, transaction)
          }

          await role.update(
            changes as Parameters<typeof role.update>[0],
            {
              transaction
            }
          )

          return this.toRole(role)
        }
      )
    } catch (error: unknown) {
      return this.handleWriteError(error)
    }
  }

  /**
   * Updates multiple role priorities atomically.
   *
   * All roles are validated before applying changes.
   */
  async updatePriorities(
    priorities: RolePriority[]
  ): Promise<number> {
    if (priorities.length === 0) return 0

    const priorityMap = new Map<string, number>()

    for (const { idRole, priority } of priorities) {
      if (priorityMap.has(idRole)) {
        throw new RoleError(
          'BAD_USER_INPUT',
          'No puedes enviar roles duplicados.'
        )
      }

      if (
        !Number.isInteger(priority) ||
        priority < 1 ||
        priority > 2147483647
      ) {
        throw new RoleError(
          'ROLE_INVALID_PRIORITY',
          'La prioridad proporcionada no es válida.'
        )
      }

      priorityMap.set(idRole, priority)
    }

    return await this.sequelize.transaction(
      async transaction => {
        const roles = await this.findLockedRoles(
          [...priorityMap.keys()],
          transaction
        )

        // Validate all roles before performing any write.
        for (const role of roles) {
          const priority = priorityMap.get(role.idRole)!

          this.assertActive(role)

          if (isSuperAdminRole(role.name)) {
            if (priority !== 1 || priority !== role.priority) {
              throw new RoleError(
                'ROLE_PROTECTED',
                'No puedes modificar la prioridad de SUPERADMIN.'
              )
            }

            continue
          }

          if (priority < 2) {
            throw new RoleError(
              'ROLE_INVALID_PRIORITY',
              'La prioridad 1 está reservada para SUPERADMIN.'
            )
          }
        }

        let affectedCount = 0

        for (const role of roles) {
          const priority = priorityMap.get(role.idRole)!

          if (role.priority === priority) {
            continue
          }

          await role.update(
            {
              priority
            },
            {
              transaction
            }
          )

          affectedCount++
        }

        return affectedCount
      }
    )
  }

  /**
   * Logically removes multiple roles.
   *
   * Historical records and relationships are preserved.
   */
  async removeMany(roleIds: string[]): Promise<number> {
    if (roleIds.length === 0) return 0

    return await this.sequelize.transaction(
      async transaction => {
        const roles = await this.findLockedRoles(
          roleIds,
          transaction
        )

        // Prevent partial deletion of protected roles.
        for (const role of roles) {
          this.assertMutable(role)
        }

        let affectedCount = 0

        for (const role of roles) {
          const state = role.getDataValue('state') as StateRole

          if (state === StateRole.INACTIVE) {
            continue
          }

          await this.requireClosedCashShifts(role.idRole, transaction)
          await role.update(
            {
              state: StateRole.INACTIVE
            },
            {
              transaction
            }
          )

          affectedCount++
        }

        return affectedCount
      }
    )
  }
}
