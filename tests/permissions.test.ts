import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import { Permission, ROLE_PERMISSIONS, assertPermission, can, rolesWith } from "../src/domain/permissions.js";
import { USER_ROLE_LABELS, groupRoleToUserRole } from "../src/domain/user-roles.js";
import { Email } from "../src/domain/value-objects/email.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;

const EXPECTED: Record<Permission, UserRole[]> = {
    [Permission.PROFILE_READ]: [HOUSEHOLD_ADMIN, MEMBER, READER],
    [Permission.USERS_READ_SELF]: [HOUSEHOLD_ADMIN, MEMBER, READER],
    [Permission.USERS_READ_ANY]: [HOUSEHOLD_ADMIN],
    [Permission.USERS_LIST]: [HOUSEHOLD_ADMIN],
    [Permission.USERS_CHANGE_ROLE]: [HOUSEHOLD_ADMIN],
    [Permission.RESOURCE_READ]: [HOUSEHOLD_ADMIN, MEMBER, READER],
    [Permission.RESOURCE_WRITE_OWN]: [HOUSEHOLD_ADMIN, MEMBER],
    [Permission.RESOURCE_MANAGE]: [HOUSEHOLD_ADMIN],
    [Permission.AUDIT_READ]: [HOUSEHOLD_ADMIN],
};

const WRITE_OR_MANAGE: Permission[] = [
    Permission.USERS_READ_ANY,
    Permission.USERS_LIST,
    Permission.USERS_CHANGE_ROLE,
    Permission.RESOURCE_WRITE_OWN,
    Permission.RESOURCE_MANAGE,
    Permission.AUDIT_READ,
];

void test("la matriz concede cada permiso exactamente a los roles esperados", () => {
    for (const permission of Object.values(Permission)) {
        for (const role of Object.values(UserRole)) {
            assert.equal(can(role, permission), EXPECTED[permission].includes(role), `${role} / ${permission}`);
        }
        assert.deepEqual(rolesWith(permission), EXPECTED[permission], permission);
    }
});

void test("el catálogo de permisos tiene nueve valores y todos están definidos en la matriz de pruebas", () => {
    assert.deepEqual(Object.values(Permission).sort(), Object.keys(EXPECTED).sort());
    assert.equal(Object.values(Permission).length, 9);
});

void test("la jerarquía es acumulativa: el Lector está contenido en el Miembro y este en el Administrador de Hogar", () => {
    for (const permission of ROLE_PERMISSIONS[READER]) assert.ok(ROLE_PERMISSIONS[MEMBER].has(permission), permission);
    for (const permission of ROLE_PERMISSIONS[MEMBER]) {
        assert.ok(ROLE_PERMISSIONS[HOUSEHOLD_ADMIN].has(permission), permission);
    }
    assert.ok(ROLE_PERMISSIONS[READER].size < ROLE_PERMISSIONS[MEMBER].size);
    assert.ok(ROLE_PERMISSIONS[MEMBER].size < ROLE_PERMISSIONS[HOUSEHOLD_ADMIN].size);
    assert.equal(ROLE_PERMISSIONS[HOUSEHOLD_ADMIN].size, Object.values(Permission).length);
});

void test("el Lector no tiene ningún permiso de escritura ni de gestión", () => {
    for (const permission of WRITE_OR_MANAGE) assert.equal(can(READER, permission), false, permission);
});

void test("el Miembro no puede listar usuarios, cambiar roles ni gestionar recursos ajenos", () => {
    for (const permission of [
        Permission.USERS_READ_ANY,
        Permission.USERS_LIST,
        Permission.USERS_CHANGE_ROLE,
        Permission.RESOURCE_MANAGE,
    ]) {
        assert.equal(can(MEMBER, permission), false, permission);
    }
    assert.equal(can(MEMBER, Permission.RESOURCE_WRITE_OWN), true);
});

void test("assertPermission lanza ForbiddenError cuando el rol no tiene el permiso y no lanza cuando lo tiene", () => {
    assert.throws(() => {
        assertPermission(READER, Permission.USERS_LIST);
    }, ForbiddenError);
    assert.throws(() => {
        assertPermission(MEMBER, Permission.USERS_CHANGE_ROLE);
    }, ForbiddenError);
    assert.doesNotThrow(() => {
        assertPermission(HOUSEHOLD_ADMIN, Permission.USERS_CHANGE_ROLE);
    });
    assert.doesNotThrow(() => {
        assertPermission(READER, Permission.PROFILE_READ);
    });
});

void test("USER_ROLE_LABELS nombra cada rol con el nombre del plan", () => {
    assert.deepEqual(USER_ROLE_LABELS, {
        HOUSEHOLD_ADMIN: "Administrador de Hogar",
        MEMBER: "Miembro / Roomie",
        READER: "Lector",
    });
    assert.deepEqual(Object.keys(USER_ROLE_LABELS), Object.values(UserRole));
});

void test("groupRoleToUserRole cubre cada rol de membresía y es inyectiva", () => {
    const mapped = Object.values(GroupRole).map((role) => groupRoleToUserRole(role));
    assert.deepEqual(mapped, [HOUSEHOLD_ADMIN, MEMBER, READER]);
    assert.equal(new Set(mapped).size, Object.values(GroupRole).length);
});

void test("withRole devuelve un usuario nuevo con otro rol y conserva el resto de campos sin mutar el original", () => {
    const original = User.restore({
        id: "u1",
        email: Email.create("a@example.test"),
        passwordHash: "hash",
        name: "Ana",
        createdAt: new Date(1000),
    });
    const promoted = original.withRole(HOUSEHOLD_ADMIN);
    assert.notEqual(promoted, original);
    assert.equal(original.role, MEMBER);
    assert.equal(promoted.role, HOUSEHOLD_ADMIN);
    assert.deepEqual(
        [promoted.id, promoted.email.toString(), promoted.passwordHash, promoted.name, promoted.createdAt],
        [original.id, original.email.toString(), original.passwordHash, original.name, original.createdAt],
    );
});

void test("AUDIT_READ es exclusivo del Administrador de Hogar y no altera la jerarquía", () => {
    assert.equal(Permission.AUDIT_READ, "audit:read");
    assert.deepEqual(rolesWith(Permission.AUDIT_READ), [HOUSEHOLD_ADMIN]);
    assert.equal(can(MEMBER, Permission.AUDIT_READ), false);
    assert.equal(can(READER, Permission.AUDIT_READ), false);
    assert.throws(() => {
        assertPermission(MEMBER, Permission.AUDIT_READ);
    }, ForbiddenError);
    assert.doesNotThrow(() => {
        assertPermission(HOUSEHOLD_ADMIN, Permission.AUDIT_READ);
    });
});
