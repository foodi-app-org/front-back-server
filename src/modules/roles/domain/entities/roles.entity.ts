/**
 * Available role states.
 */
export enum StateRole {
  ACTIVE = 1,
  INACTIVE = 0
}

/**
 * Available permission actions.
 */
export enum PermissionAction {
  CREATE = 'create',
  READ = 'read',
  UPDATE = 'update',
  DELETE = 'delete',
  APPROVE = 'approve',
  CANCEL = 'cancel',
  EXPORT = 'export',
  /** Alcance de visibilidad: ver lo que atienden otros empleados (ventas, mesas). */
  READ_ALL = 'read_all'
}

/**
 * Reserved system role.
 */
export const SUPERADMIN_ROLE = 'SUPERADMIN'

/**
 * Permissions grouped by module or submodule view.
 */
export type RolePermissions = Record<string, PermissionAction[]>

/**
 * Determines whether a role is a SUPERADMIN.
 */
export const isSuperAdminRole = (name: string): boolean => {
  return name.trim().toUpperCase() === SUPERADMIN_ROLE
}

/**
 * Role entity that represents the business object.
 */
export class Role {
  constructor(
    public readonly idRole: string,
    public readonly idStore: string,
    public priority: number | null,
    public name: string,
    public description: string | null,
    public state: StateRole,
    public permissions: RolePermissions,
    public readonly createdAt: Date,
    public updatedAt: Date
  ) {}
}

/**
 * Attributes required to create a new role.
 */
export type NewRole = Omit<
  Role,
  'idRole' | 'idStore' | 'createdAt' | 'updatedAt'
>

/**
 * Attributes that can be modified.
 */
export type RoleChanges = Partial<
  Pick<Role, 'name' | 'description' | 'permissions'>
>

/**
 * Role priority configuration.
 */
export interface RolePriority {
  idRole: string
  priority: number
}
