import type { RolePriority } from '../../domain/entities/roles.entity'

/**
 * Data required to create a custom role.
 */
export interface CreateRoleDTO {
  name: string
  priority?: number | null
  description?: string | null
  permissions: Record<string, unknown>
}

/**
 * Data allowed when updating an existing role.
 */
export interface UpdateRoleDTO {
  name?: string | null
  description?: string | null
  permissions?: Record<string, unknown> | null
}

/**
 * Arguments for retrieving all roles.
 */
export interface GetRolesArgs {
  includeInactive?: boolean | null
}

/**
 * Arguments for retrieving a single role.
 */
export interface GetRoleArgs {
  idRole: string
}

/**
 * Arguments for creating a role.
 */
export interface NewRoleArgs {
  input: CreateRoleDTO
}

/**
 * Arguments for updating a role.
 */
export interface UpdateRoleArgs {
  idRole: string
  input: UpdateRoleDTO
}

/**
 * Arguments for updating multiple role priorities.
 */
export interface UpdateRolesPriorityArgs {
  roles: RolePriority[]
}

/**
 * Arguments for removing multiple roles.
 */
export interface RemoveRolesArgs {
  roleIds: string[]
}
