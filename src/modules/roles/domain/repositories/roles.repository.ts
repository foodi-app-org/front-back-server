import {
  NewRole,
  Role,
  RoleChanges,
  RolePriority
} from '../entities/roles.entity'

/**
 * Role persistence contract.
 */
export interface IRoleRepository {
  create(data: NewRole): Promise<Role>

  findById(idRole: string): Promise<Role | null>

  findByName(name: string): Promise<Role | null>

  findAll(includeInactive?: boolean): Promise<Role[]>

  getNextPriority(): Promise<number>

  update(
    idRole: string,
    changes: RoleChanges
  ): Promise<Role>

  updatePriorities(
    roles: RolePriority[]
  ): Promise<number>

  removeMany(
    roleIds: string[]
  ): Promise<number>
}
