import type { Group } from "../../domain/entities/group.js";
import type { GroupMembership } from "../../domain/entities/group-membership.js";
import { UserRole } from "../../domain/enums.js";
import { ForbiddenError, NotFoundError } from "../../domain/errors.js";
import { isUuid } from "../../domain/identifiers.js";
import { Permission, assertPermission, can } from "../../domain/permissions.js";
import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";
import type { IGroupRepository } from "../../domain/repositories/group-repository.js";
import { groupRoleToUserRole } from "../../domain/user-roles.js";
import type { AuthenticatedContext } from "../request-context.js";

export interface GroupAccess {
    group: Group;
    role: UserRole;
    membership: GroupMembership | null;
}

export interface GroupAccessRepositories {
    groups: Pick<IGroupRepository, "findById">;
    memberships: Pick<IGroupMembershipRepository, "find" | "findActive">;
}

// Gestionar un hogar es un permiso del rol en el hogar, no del rol de sistema: quien administra su propio hogar
// solo necesita poder escribir a nivel global.
function globalPermissionFor(permission: Permission): Permission {
    return permission === Permission.RESOURCE_MANAGE ? Permission.RESOURCE_WRITE_OWN : permission;
}

export function canManageOwn(role: UserRole, isOwner: boolean): boolean {
    return can(role, isOwner ? Permission.RESOURCE_WRITE_OWN : Permission.RESOURCE_MANAGE);
}

export function permissionForOwnership(isOwner: boolean): Permission {
    return isOwner ? Permission.RESOURCE_WRITE_OWN : Permission.RESOURCE_MANAGE;
}

export async function authorizeInGroup(
    input: GroupAccessRepositories & { context: AuthenticatedContext; groupId: string; permission: Permission },
): Promise<GroupAccess> {
    const { context, permission, groups, memberships } = input;
    assertPermission(context.role, globalPermissionFor(permission));

    const groupId = input.groupId.toLowerCase();
    const isGlobalAdmin = context.role === UserRole.HOUSEHOLD_ADMIN;
    const wellFormed = isUuid(groupId);

    const membership = wellFormed ? await memberships.find(groupId, context.ownerUserId) : null;
    // Sin pertenencia se responde 403 exista o no el hogar para no revelar su existencia.
    if (!membership && !isGlobalAdmin) throw new ForbiddenError("forbidden", "not_owner_or_member");

    const group = wellFormed ? await groups.findById(groupId) : null;
    if (!group) throw new NotFoundError("group not found");

    const role = isGlobalAdmin || !membership ? UserRole.HOUSEHOLD_ADMIN : groupRoleToUserRole(membership.role);
    assertPermission(role, permission);
    return { group, role, membership };
}

// Autoriza, toma el bloqueo del hogar y vuelve a autorizar: quien no pertenece nunca bloquea (no puede frenar ni
// medir un hogar ajeno) y, bajo el bloqueo, un hogar borrado, una pertenencia retirada o un rol cambiado deciden.
export async function authorizeInGroupLocked(
    input: Parameters<typeof authorizeInGroup>[0] & { groups: Pick<IGroupRepository, "findById" | "lockForUpdate"> },
): Promise<GroupAccess> {
    const first = await authorizeInGroup(input);
    await input.groups.lockForUpdate(first.group.id);
    return authorizeInGroup(input);
}

export interface GroupBound {
    groupId: string;
    isDeleted(): boolean;
}

export interface ResourceAccess<T> extends GroupAccess {
    resource: T;
}

// El recurso se busca incluyendo eliminados: quien pertenece al hogar recibe 404 al tocar uno borrado y quien no,
// 403. Un id inexistente o mal formado es 403 salvo para el administrador global, que sí puede saber que no existe.
export async function authorizeResource<T extends GroupBound>(
    input: GroupAccessRepositories & {
        context: AuthenticatedContext;
        resourceId: string;
        find: (id: string) => Promise<T | null>;
        permission: (resource: T) => Permission;
    },
): Promise<ResourceAccess<T>> {
    const { context } = input;
    const id = input.resourceId.toLowerCase();
    const resource = isUuid(id) ? await input.find(id) : null;
    if (!resource) {
        if (context.role === UserRole.HOUSEHOLD_ADMIN) throw new NotFoundError("resource not found");
        throw new ForbiddenError("forbidden", "not_owner_or_member");
    }
    const access = await authorizeInGroup({
        context,
        groupId: resource.groupId,
        permission: input.permission(resource),
        groups: input.groups,
        memberships: input.memberships,
    });
    if (resource.isDeleted()) throw new NotFoundError("resource not found");
    return { ...access, resource };
}
