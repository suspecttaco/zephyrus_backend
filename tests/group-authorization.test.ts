import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { authorizeInGroup, authorizeResource, canManageOwn } from "../src/application/guards/authorize-in-group.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import { Permission } from "../src/domain/permissions.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const { RESOURCE_READ, RESOURCE_WRITE_OWN, RESOURCE_MANAGE } = Permission;

async function setup() {
    const repos = createMemoryRepositories();
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: randomUUID() });
    await repos.groupRepository.save(group);
    const join = async (role: GroupRole): Promise<string> => {
        const userId = randomUUID();
        await repos.groupMembershipRepository.save(new GroupMembership({ groupId: group.id, userId, role }));
        return userId;
    };
    const ctx = (ownerUserId: string, role: UserRole): AuthenticatedContext => ({ ownerUserId, role });
    const authorize = (context: AuthenticatedContext, permission: Permission, groupId = group.id) =>
        authorizeInGroup({
            context,
            groupId,
            permission,
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
        });
    return { repos, group, join, ctx, authorize };
}

const MATRIX: [GroupRole, Permission, boolean][] = [
    [GroupRole.READER, RESOURCE_READ, true],
    [GroupRole.READER, RESOURCE_WRITE_OWN, false],
    [GroupRole.READER, RESOURCE_MANAGE, false],
    [GroupRole.MEMBER, RESOURCE_READ, true],
    [GroupRole.MEMBER, RESOURCE_WRITE_OWN, true],
    [GroupRole.MEMBER, RESOURCE_MANAGE, false],
    [GroupRole.GROUP_ADMIN, RESOURCE_READ, true],
    [GroupRole.GROUP_ADMIN, RESOURCE_WRITE_OWN, true],
    [GroupRole.GROUP_ADMIN, RESOURCE_MANAGE, true],
];

for (const [groupRole, permission, allowed] of MATRIX) {
    void test(`el rol de hogar ${groupRole} ${allowed ? "supera" : "no supera"} ${permission}`, async () => {
        const { join, ctx, authorize } = await setup();
        const userId = await join(groupRole);
        const outcome = authorize(ctx(userId, UserRole.MEMBER), permission);
        if (allowed) {
            assert.equal((await outcome).membership.role, groupRole);
        } else {
            await assert.rejects(outcome, ForbiddenError);
        }
    });
}

void test("quien no pertenece al hogar recibe 403 exista o no el hogar, sea o no un UUID", async () => {
    const { ctx, authorize, group } = await setup();
    const stranger = ctx(randomUUID(), UserRole.MEMBER);
    await assert.rejects(authorize(stranger, RESOURCE_READ), ForbiddenError);
    await assert.rejects(authorize(stranger, RESOURCE_READ, randomUUID()), ForbiddenError);
    await assert.rejects(authorize(stranger, RESOURCE_READ, "1"), ForbiddenError);
    assert.ok(group.id);
});

void test("el administrador del sistema sin pertenencia recibe 403 como cualquiera, exista o no el hogar", async () => {
    const { ctx, authorize, group } = await setup();
    const admin = ctx(randomUUID(), UserRole.SYSTEM_ADMIN);
    for (const groupId of [group.id, randomUUID(), "1"]) {
        await assert.rejects(authorize(admin, RESOURCE_READ, groupId), ForbiddenError);
    }
});

void test("el administrador del sistema miembro tiene solo lo de su rol de hogar", async () => {
    const { join, ctx, authorize } = await setup();
    const admin = ctx(await join(GroupRole.MEMBER), UserRole.SYSTEM_ADMIN);
    assert.equal((await authorize(admin, RESOURCE_WRITE_OWN)).role, GroupRole.MEMBER);
    await assert.rejects(authorize(admin, RESOURCE_MANAGE), ForbiddenError);
});

void test("un hogar eliminado da 404 a sus miembros", async () => {
    const { repos, join, ctx, authorize, group } = await setup();
    const userId = await join(GroupRole.GROUP_ADMIN);
    await repos.groupRepository.softDelete(group.id, new Date());
    await assert.rejects(authorize(ctx(userId, UserRole.MEMBER), RESOURCE_READ), NotFoundError);
});

void test("un Lector global con membresía de administrador no puede escribir: gana el permiso global", async () => {
    const { join, ctx, authorize } = await setup();
    const userId = await join(GroupRole.GROUP_ADMIN);
    const reader = ctx(userId, UserRole.READER);
    await assert.rejects(authorize(reader, RESOURCE_WRITE_OWN), ForbiddenError);
    await assert.rejects(authorize(reader, RESOURCE_MANAGE), ForbiddenError);
    assert.equal((await authorize(reader, RESOURCE_READ)).role, GroupRole.GROUP_ADMIN);
});

void test("la degradación de rol en el hogar surte efecto en la siguiente lectura", async () => {
    const { repos, join, ctx, authorize, group } = await setup();
    const userId = await join(GroupRole.GROUP_ADMIN);
    const context = ctx(userId, UserRole.MEMBER);
    await authorize(context, RESOURCE_MANAGE);
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId, role: GroupRole.READER }),
    );
    await assert.rejects(authorize(context, RESOURCE_MANAGE), ForbiddenError);
    await repos.groupMembershipRepository.remove(group.id, userId);
    await assert.rejects(authorize(context, RESOURCE_READ), ForbiddenError);
});

void test("canManageOwn exige gestión para lo ajeno y escritura para lo propio", () => {
    assert.equal(canManageOwn(GroupRole.MEMBER, true), true);
    assert.equal(canManageOwn(GroupRole.MEMBER, false), false);
    assert.equal(canManageOwn(GroupRole.GROUP_ADMIN, false), true);
    assert.equal(canManageOwn(GroupRole.READER, true), false);
});

void test("un recurso eliminado da 404 a miembros y 403 a ajenos; uno inexistente, 403 a todos, también al administrador del sistema", async () => {
    const { repos, join, ctx, group } = await setup();
    const memberId = await join(GroupRole.MEMBER);
    const deletedId = randomUUID();
    const resources = new Map<string, { groupId: string; isDeleted: () => boolean }>([
        [deletedId, { groupId: group.id, isDeleted: () => true }],
    ]);
    const check = (context: AuthenticatedContext, id: string) =>
        authorizeResource({
            context,
            resourceId: id,
            find: (key) => Promise.resolve(resources.get(key) ?? null),
            permission: () => RESOURCE_READ,
            groups: repos.groupRepository,
            memberships: repos.groupMembershipRepository,
        });
    await assert.rejects(check(ctx(memberId, UserRole.MEMBER), deletedId), NotFoundError);
    await assert.rejects(check(ctx(randomUUID(), UserRole.MEMBER), deletedId), ForbiddenError);
    await assert.rejects(check(ctx(memberId, UserRole.MEMBER), randomUUID()), ForbiddenError);
    await assert.rejects(check(ctx(memberId, UserRole.MEMBER), "1"), ForbiddenError);
    await assert.rejects(check(ctx(randomUUID(), UserRole.SYSTEM_ADMIN), randomUUID()), ForbiddenError);
});
