import {
  CreateRoleDTO,
  UpdateRoleDTO
} from '../dto/roles.dto'

import {
  isSuperAdminRole,
  PermissionAction,
  Role,
  RoleChanges,
  RolePermissions,
  RolePriority,
  StateRole
} from '../../domain/entities/roles.entity'

import { RoleError } from '../../domain/errors/roles.error'
import { isActionAllowedForView, isKnownView } from '../../../../shared/infrastructure/authorization/permission-catalog'
import { IRoleRepository } from '../../domain/repositories/roles.repository'

const MAX_INT = 2147483647

const ALLOWED_PERMISSIONS = new Set<string>(
  Object.values(PermissionAction)
)

export class RoleUseCase {
  constructor(
    private readonly repository: IRoleRepository
  ) {}

  /**
   * Only the active SUPERADMIN can administer roles.
   */
  async assertSuperAdmin(idRole: string): Promise<void> {
    const role = await this.repository.findById(idRole)

    if (
      !role ||
      role.state !== StateRole.ACTIVE ||
      !isSuperAdminRole(role.name)
    ) {
      throw new RoleError(
        'FORBIDDEN',
        'No tienes permisos para administrar roles.'
      )
    }
  }

  private validateId(idRole: string): void {
    if (typeof idRole !== 'string' || !idRole.trim()) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'Debes proporcionar un identificador válido.'
      )
    }
  }

  private validateName(name: unknown): string {
    if (typeof name !== 'string') {
      throw new RoleError(
        'BAD_USER_INPUT',
        'El nombre del rol es obligatorio.'
      )
    }

    const normalized = name.trim().toUpperCase()

    if (
      normalized.length < 2 ||
      normalized.length > 100
    ) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'El nombre debe contener entre 2 y 100 caracteres.'
      )
    }

    if (isSuperAdminRole(normalized)) {
      throw new RoleError(
        'ROLE_PROTECTED',
        'SUPERADMIN es un nombre reservado.'
      )
    }

    return normalized
  }

  private validateDescription(
    description: unknown
  ): string | null {
    if (description === undefined || description === null) {
      return null
    }

    if (typeof description !== 'string') {
      throw new RoleError(
        'BAD_USER_INPUT',
        'La descripción no es válida.'
      )
    }

    const normalized = description.trim()

    if (normalized.length > 255) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'La descripción no puede superar los 255 caracteres.'
      )
    }

    return normalized || null
  }

  private validatePriority(
    priority: number,
    min = 2
  ): void {
    if (
      !Number.isInteger(priority) ||
      priority < min ||
      priority > MAX_INT
    ) {
      throw new RoleError(
        'BAD_USER_INPUT',
        `La prioridad debe ser un entero mayor o igual a ${min}.`
      )
    }
  }

  private normalizePermissions(
    permissions: unknown
  ): RolePermissions {
    if (
      !permissions ||
      typeof permissions !== 'object' ||
      Array.isArray(permissions)
    ) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'La estructura de permisos no es válida.'
      )
    }

    const result = new Map<string, PermissionAction[]>()

    for (const [module, actions] of Object.entries(permissions)) {
      const moduleName = module.trim().toLowerCase()

      if (
        !moduleName ||
        moduleName.length > 128 ||
        ['__proto__', 'constructor', 'prototype'].includes(moduleName)
      ) {
        throw new RoleError(
          'BAD_USER_INPUT',
          'El nombre del módulo no es válido.'
        )
      }

      if (!isKnownView(moduleName)) {
        throw new RoleError(
          'BAD_USER_INPUT',
          `El módulo ${moduleName} no existe en el catálogo de permisos.`
        )
      }

      if (result.has(moduleName)) {
        throw new RoleError(
          'BAD_USER_INPUT',
          `El módulo ${moduleName} está duplicado.`
        )
      }

      if (!Array.isArray(actions)) {
        throw new RoleError(
          'BAD_USER_INPUT',
          `Los permisos de ${moduleName} deben ser un arreglo.`
        )
      }

      const normalizedActions = new Set<PermissionAction>()

      for (const action of actions) {
        if (typeof action !== 'string') {
          throw new RoleError(
            'BAD_USER_INPUT',
            'Se encontró un permiso inválido.'
          )
        }

        const normalized = action.trim().toLowerCase()

        if (!ALLOWED_PERMISSIONS.has(normalized)) {
          throw new RoleError(
            'BAD_USER_INPUT',
            `El permiso ${normalized} no está permitido.`
          )
        }

        if (!isActionAllowedForView(moduleName, normalized)) {
          throw new RoleError(
            'BAD_USER_INPUT',
            `La acción ${normalized} no aplica al módulo ${moduleName}.`
          )
        }

        normalizedActions.add(
          normalized as PermissionAction
        )
      }

      result.set(
        moduleName,
        [...normalizedActions]
      )
    }

    return Object.fromEntries(result)
  }

  /**
   * Create a custom role.
   */
  async create(input: CreateRoleDTO): Promise<Role> {
    const name = this.validateName(input.name)

    const existingRole = await this.repository.findByName(name)

    if (existingRole) {
      throw new RoleError(
        'ROLE_NAME_ALREADY_EXISTS',
        `Ya existe un rol con el nombre ${name}.`
      )
    }

    const priority = input.priority ??
      await this.repository.getNextPriority()

    this.validatePriority(priority)

    return await this.repository.create({
      name,
      priority,
      description: this.validateDescription(input.description),
      permissions: this.normalizePermissions(input.permissions),
      state: StateRole.ACTIVE
    })
  }

  /**
   * Get all roles.
   */
  async findAll(includeInactive = false): Promise<Role[]> {
    return await this.repository.findAll(includeInactive)
  }

  /**
   * Get a role by ID.
   */
  async findById(idRole: string): Promise<Role | null> {
    this.validateId(idRole)

    return await this.repository.findById(idRole)
  }

  /**
   * Update role information and permissions.
   */
  async update(
    idRole: string,
    input: UpdateRoleDTO
  ): Promise<Role> {
    this.validateId(idRole)

    const currentRole = await this.repository.findById(idRole)

    if (!currentRole) {
      throw new RoleError(
        'ROLE_NOT_FOUND',
        'El rol no existe.'
      )
    }

    if (isSuperAdminRole(currentRole.name)) {
      throw new RoleError(
        'ROLE_PROTECTED',
        'No puedes modificar el rol SUPERADMIN.'
      )
    }

    if (currentRole.state !== StateRole.ACTIVE) {
      throw new RoleError(
        'ROLE_INACTIVE',
        'No puedes modificar un rol inactivo.'
      )
    }

    const changes: RoleChanges = {}

    if (input.name !== undefined) {
      const name = this.validateName(input.name)

      const existing = await this.repository.findByName(name)

      if (existing && existing.idRole !== idRole) {
        throw new RoleError(
          'ROLE_NAME_ALREADY_EXISTS',
          `Ya existe un rol con el nombre ${name}.`
        )
      }

      changes.name = name
    }

    if (input.description !== undefined) {
      changes.description = this.validateDescription(
        input.description
      )
    }

    if (input.permissions !== undefined) {
      changes.permissions = this.normalizePermissions(
        input.permissions
      )
    }

    if (Object.keys(changes).length === 0) {
      return currentRole
    }

    return await this.repository.update(
      idRole,
      changes
    )
  }

  /**
   * Reorder roles.
   */
  async updatePriorities(
    roles: RolePriority[]
  ): Promise<number> {
    if (!Array.isArray(roles) || roles.length === 0) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'Debes proporcionar al menos un rol.'
      )
    }

    const ids = new Set<string>()

    for (const role of roles) {
      this.validateId(role.idRole)
      this.validatePriority(role.priority, 1)

      if (ids.has(role.idRole)) {
        throw new RoleError(
          'BAD_USER_INPUT',
          'No puedes enviar roles duplicados.'
        )
      }

      ids.add(role.idRole)
    }

    return await this.repository.updatePriorities(roles)
  }

  /**
   * Deactivate roles.
   */
  async removeMany(roleIds: string[]): Promise<number> {
    if (!Array.isArray(roleIds) || roleIds.length === 0) {
      throw new RoleError(
        'BAD_USER_INPUT',
        'Debes seleccionar al menos un rol.'
      )
    }

    for (const idRole of roleIds) {
      this.validateId(idRole)
    }

    return await this.repository.removeMany(
      [...new Set(roleIds)]
    )
  }
}
