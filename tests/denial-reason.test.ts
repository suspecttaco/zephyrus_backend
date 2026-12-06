import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizeInGroup, authorizeResource } from "../src/application/guards/authorize-in-group.js";
import { UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import { Permission, assertPermission } from "../src/domain/permissions.js";
import { createMemoryRepositories } from "./helpers.js";

function thrown(action: () => unknown): ForbiddenError {
    try {
        action();
    } catch (error) {
        assert.ok(error instanceof ForbiddenError);
        return error;
    }
    return assert.fail("expected a ForbiddenError");
}

void test("E6: sin motivo explicito ForbiddenError es policy_rule y conserva el mensaje", () => {
    const error = new ForbiddenError("forbidden");
    assert.deepEqual([error.reason, error.message], ["policy_rule", "forbidden"]);
});

void test("E6: assertPermission etiqueta insufficient_role", () => {
    assert.equal(
        thrown(() => {
            assertPermission(UserRole.READER, Permission.AUDIT_READ);
        }).reason,
        "insufficient_role",
    );
});

void test("E6: authorizeInGroup etiqueta not_owner_or_member sin pertenencia y authorizeResource con recurso ajeno", async () => {
    const repos = createMemoryRepositories();
    const context = { ownerUserId: randomUUID(), role: UserRole.MEMBER };
    await assert.rejects(
        () =>
            authorizeInGroup({
                context,
                groupId: randomUUID(),
                permission: Permission.RESOURCE_READ,
                groups: repos.groupRepository,
                memberships: repos.groupMembershipRepository,
            }),
        (error: unknown) => error instanceof ForbiddenError && error.reason === "not_owner_or_member",
    );
    await assert.rejects(
        () =>
            authorizeResource({
                context,
                resourceId: randomUUID(),
                find: () => Promise.resolve(null),
                permission: () => Permission.RESOURCE_READ,
                groups: repos.groupRepository,
                memberships: repos.groupMembershipRepository,
            }),
        (error: unknown) => error instanceof ForbiddenError && error.reason === "not_owner_or_member",
    );
});

void test("E6: el permiso insuficiente dentro de authorizeInGroup es insufficient_role", async () => {
    const repos = createMemoryRepositories();
    const context = { ownerUserId: randomUUID(), role: UserRole.READER };
    await assert.rejects(
        () =>
            authorizeInGroup({
                context,
                groupId: randomUUID(),
                permission: Permission.RESOURCE_WRITE_OWN,
                groups: repos.groupRepository,
                memberships: repos.groupMembershipRepository,
            }),
        (error: unknown) => error instanceof ForbiddenError && error.reason === "insufficient_role",
    );
});
