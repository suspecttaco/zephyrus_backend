import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import {
    Permission,
    ROLE_PERMISSIONS,
    assertPermission,
    can,
    rolesWith,
    GROUP_ROLE_PERMISSIONS,
    canInGroup,
} from "../src/domain/permissions.js";
import { GROUP_ROLE_LABELS, USER_ROLE_LABELS } from "../src/domain/user-roles.js";
import { Email } from "../src/domain/value-objects/email.js";

const { SYSTEM_ADMIN, MEMBER, READER } = UserRole;

const EXPECTED: Record<Permission, UserRole[]> = {
    [Permission.PROFILE_READ]: [SYSTEM_ADMIN, MEMBER, READER],
    [Permission.USERS_READ_SELF]: [SYSTEM_ADMIN, MEMBER, READER],
    [Permission.USERS_READ_ANY]: [SYSTEM_ADMIN],
    [Permission.USERS_LIST]: [SYSTEM_ADMIN],
    [Permission.USERS_CHANGE_ROLE]: [SYSTEM_ADMIN],
    [Permission.RESOURCE_READ]: [SYSTEM_ADMIN, MEMBER, READER],
    [Permission.RESOURCE_WRITE_OWN]: [SYSTEM_ADMIN, MEMBER],
    [Permission.RESOURCE_MANAGE]: [SYSTEM_ADMIN],
    [Permission.AUDIT_READ]: [SYSTEM_ADMIN],
    [Permission.FEEDBACK_SEND]: [SYSTEM_ADMIN, MEMBER, READER],
    [Permission.FEEDBACK_MANAGE]: [SYSTEM_ADMIN],
    [Permission.SUPPORT_MANAGE]: [SYSTEM_ADMIN],
    [Permission.RELEASE_NOTES_READ]: [SYSTEM_ADMIN, MEMBER, READER],
    [Permission.RELEASE_NOTES_MANAGE]: [SYSTEM_ADMIN],
};

const WRITE_OR_MANAGE: Permission[] = [
    Permission.USERS_READ_ANY,
    Permission.USERS_LIST,
    Permission.USERS_CHANGE_ROLE,
    Permission.RESOURCE_WRITE_OWN,
    Permission.RESOURCE_MANAGE,
    Permission.AUDIT_READ,
    Permission.FEEDBACK_MANAGE,
    Permission.SUPPORT_MANAGE,
    Permission.RELEASE_NOTES_MANAGE,
];

void test("la matriz concede cada permiso exactamente a los roles esperados", () => {
    for (const permission of Object.values(Permission)) {
        for (const role of Object.values(UserRole)) {
            assert.equal(can(role, permission), EXPECTED[permission].includes(role), `${role} / ${permission}`);
        }
        assert.deepEqual(rolesWith(permission), EXPECTED[permission], permission);
    }
});

void test("el catálogo de permisos tiene catorce valores y todos están definidos en la matriz de pruebas", () => {
    assert.deepEqual(Object.values(Permission).sort(), Object.keys(EXPECTED).sort());
    assert.equal(Object.values(Permission).length, 14);
});

void test("la jerarquía es acumulativa: el Lector está contenido en el Miembro y este en el Administrador de Hogar", () => {
    for (const permission of ROLE_PERMISSIONS[READER]) assert.ok(ROLE_PERMISSIONS[MEMBER].has(permission), permission);
    for (const permission of ROLE_PERMISSIONS[MEMBER]) {
        assert.ok(ROLE_PERMISSIONS[SYSTEM_ADMIN].has(permission), permission);
    }
    assert.ok(ROLE_PERMISSIONS[READER].size < ROLE_PERMISSIONS[MEMBER].size);
    assert.ok(ROLE_PERMISSIONS[MEMBER].size < ROLE_PERMISSIONS[SYSTEM_ADMIN].size);
    assert.equal(ROLE_PERMISSIONS[SYSTEM_ADMIN].size, Object.values(Permission).length);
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
        assertPermission(SYSTEM_ADMIN, Permission.USERS_CHANGE_ROLE);
    });
    assert.doesNotThrow(() => {
        assertPermission(READER, Permission.PROFILE_READ);
    });
});

void test("el rol del sistema y el del hogar tienen nombres distintos", () => {
    assert.deepEqual(USER_ROLE_LABELS, {
        SYSTEM_ADMIN: "Administrador del sistema",
        MEMBER: "Miembro / Roomie",
        READER: "Lector",
    });
    assert.deepEqual(GROUP_ROLE_LABELS, {
        GROUP_ADMIN: "Administrador del hogar",
        MEMBER: "Miembro / Roomie",
        READER: "Lector",
    });
    assert.deepEqual(Object.keys(USER_ROLE_LABELS), Object.values(UserRole));
    assert.deepEqual(Object.keys(GROUP_ROLE_LABELS), Object.values(GroupRole));
});

void test("ningún rol de hogar concede permisos de sistema", () => {
    const resource = [Permission.RESOURCE_READ, Permission.RESOURCE_WRITE_OWN, Permission.RESOURCE_MANAGE];
    for (const role of Object.values(GroupRole)) {
        assert.ok([...GROUP_ROLE_PERMISSIONS[role]].every((permission) => resource.includes(permission as never)));
        assert.equal(canInGroup(role, Permission.AUDIT_READ), false);
    }
    assert.deepEqual([...GROUP_ROLE_PERMISSIONS[GroupRole.GROUP_ADMIN]], resource);
});

void test("withRole devuelve un usuario nuevo con otro rol y conserva el resto de campos sin mutar el original", () => {
    const original = User.restore({
        id: "u1",
        email: Email.create("a@example.test"),
        passwordHash: "hash",
        name: "Ana",
        createdAt: new Date(1000),
    });
    const promoted = original.withRole(SYSTEM_ADMIN);
    assert.notEqual(promoted, original);
    assert.equal(original.role, MEMBER);
    assert.equal(promoted.role, SYSTEM_ADMIN);
    assert.deepEqual(
        [promoted.id, promoted.email.toString(), promoted.passwordHash, promoted.name, promoted.createdAt],
        [original.id, original.email.toString(), original.passwordHash, original.name, original.createdAt],
    );
});

void test("AUDIT_READ es exclusivo del Administrador del sistema y no altera la jerarquía", () => {
    assert.equal(Permission.AUDIT_READ, "audit:read");
    assert.deepEqual(rolesWith(Permission.AUDIT_READ), [SYSTEM_ADMIN]);
    assert.equal(can(MEMBER, Permission.AUDIT_READ), false);
    assert.equal(can(READER, Permission.AUDIT_READ), false);
    assert.throws(() => {
        assertPermission(MEMBER, Permission.AUDIT_READ);
    }, ForbiddenError);
    assert.doesNotThrow(() => {
        assertPermission(SYSTEM_ADMIN, Permission.AUDIT_READ);
    });
});
