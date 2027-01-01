import { GroupRole, UserRole } from "./enums.js";
import { ForbiddenError } from "./errors.js";

export const Permission = {
    PROFILE_READ: "profile:read",
    USERS_READ_SELF: "users:read-self",
    USERS_READ_ANY: "users:read-any",
    USERS_LIST: "users:list",
    USERS_CHANGE_ROLE: "users:change-role",
    RESOURCE_READ: "resource:read",
    RESOURCE_WRITE_OWN: "resource:write-own",
    RESOURCE_MANAGE: "resource:manage",
    AUDIT_READ: "audit:read",
    FEEDBACK_SEND: "feedback:send",
    FEEDBACK_MANAGE: "feedback:manage",
    SUPPORT_MANAGE: "support:manage",
    RELEASE_NOTES_READ: "release-notes:read",
    RELEASE_NOTES_MANAGE: "release-notes:manage",
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

const READER_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
    Permission.PROFILE_READ,
    Permission.USERS_READ_SELF,
    Permission.RESOURCE_READ,
    Permission.FEEDBACK_SEND,
    Permission.RELEASE_NOTES_READ,
]);

const MEMBER_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
    ...READER_PERMISSIONS,
    Permission.RESOURCE_WRITE_OWN,
]);

const SYSTEM_ADMIN_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
    ...MEMBER_PERMISSIONS,
    Permission.USERS_READ_ANY,
    Permission.USERS_LIST,
    Permission.USERS_CHANGE_ROLE,
    Permission.RESOURCE_MANAGE,
    Permission.AUDIT_READ,
    Permission.FEEDBACK_MANAGE,
    Permission.SUPPORT_MANAGE,
    Permission.RELEASE_NOTES_MANAGE,
]);

// Cada conjunto contiene al anterior por construcción, así que la jerarquía no depende de mantener tres listas a mano.
export const ROLE_PERMISSIONS: Readonly<Record<UserRole, ReadonlySet<Permission>>> = {
    [UserRole.READER]: READER_PERMISSIONS,
    [UserRole.MEMBER]: MEMBER_PERMISSIONS,
    [UserRole.SYSTEM_ADMIN]: SYSTEM_ADMIN_PERMISSIONS,
};

export function can(role: UserRole, permission: Permission): boolean {
    return ROLE_PERMISSIONS[role].has(permission);
}

export function assertPermission(role: UserRole, permission: Permission): void {
    if (!can(role, permission)) throw new ForbiddenError("forbidden", "insufficient_role");
}

export function rolesWith(permission: Permission): readonly UserRole[] {
    return Object.values(UserRole).filter((role) => can(role, permission));
}

// El rol dentro de un hogar no concede nada fuera de él: nunca incluye permisos de sistema.
export const GROUP_ROLE_PERMISSIONS: Readonly<Record<GroupRole, ReadonlySet<Permission>>> = {
    [GroupRole.READER]: new Set<Permission>([Permission.RESOURCE_READ]),
    [GroupRole.MEMBER]: new Set<Permission>([Permission.RESOURCE_READ, Permission.RESOURCE_WRITE_OWN]),
    [GroupRole.GROUP_ADMIN]: new Set<Permission>([
        Permission.RESOURCE_READ,
        Permission.RESOURCE_WRITE_OWN,
        Permission.RESOURCE_MANAGE,
    ]),
};

export function canInGroup(role: GroupRole, permission: Permission): boolean {
    return GROUP_ROLE_PERMISSIONS[role].has(permission);
}

export function assertInGroup(role: GroupRole, permission: Permission): void {
    if (!canInGroup(role, permission)) throw new ForbiddenError("forbidden", "insufficient_role");
}
