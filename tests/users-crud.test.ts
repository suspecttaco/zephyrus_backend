import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;
const NEW_USER = { email: "nuevo@example.test", password: "clave-segura-1", name: "Nuevo" };

void test("el administrador crea un usuario con rol; sin rol queda como Miembro y la contraseña no se expone", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const plain = await app.call("POST", "/api/v1/usuarios", admin, NEW_USER);
        assert.equal(plain.status, 201);
        assert.deepEqual(Object.keys(plain.body).sort(), ["createdAt", "email", "emailVerified", "id", "name", "role"]);
        assert.equal(plain.body.role, MEMBER);

        const reader = await app.call("POST", "/api/v1/usuarios", admin, {
            ...NEW_USER,
            email: "lector@example.test",
            role: READER,
        });
        assert.equal(reader.body.role, READER);
        const stored = await app.repos.userRepository.findByEmail("lector@example.test");
        assert.ok(stored);
        assert.notEqual(stored.passwordHash, NEW_USER.password);
        assert.match(stored.passwordHash, /^\$2[aby]\$/);
    });
});

void test("crear un usuario valida: 400 de forma y contraseña, 409 correo repetido, 403 y 401 por rol", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const member = await app.actor(MEMBER);
        const reader = await app.actor(READER);
        for (const body of [
            {},
            { ...NEW_USER, password: "corta1" },
            { ...NEW_USER, password: "sinnumeros" },
            { ...NEW_USER, role: "ROOT" },
            { ...NEW_USER, extra: 1 },
            { ...NEW_USER, email: "no-es-correo" },
        ]) {
            const reply = await app.call("POST", "/api/v1/usuarios", admin, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
        }
        assert.equal((await app.call("POST", "/api/v1/usuarios", admin, NEW_USER)).status, 201);
        const duplicate = await app.call("POST", "/api/v1/usuarios", admin, {
            ...NEW_USER,
            email: "NUEVO@example.test",
        });
        assert.equal(duplicate.status, 409);
        assert.equal(errorCode(duplicate), "conflict");
        for (const who of [member, reader]) {
            assert.equal((await app.call("POST", "/api/v1/usuarios", who, NEW_USER)).status, 403);
        }
        assert.equal((await app.call("POST", "/api/v1/usuarios", undefined, NEW_USER)).status, 401);
    });
});

void test("un usuario edita su propio nombre y correo y el administrador edita a cualquiera; no cambia rol ni contraseña", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const ana = await app.actor(MEMBER, "ana@example.test");
        const lector = await app.actor(READER, "lector@example.test");
        const path = `/api/v1/usuarios/${ana.user.id}`;

        const own = await app.call("PATCH", path, ana, { name: "  Ana Pérez " });
        assert.equal(own.status, 200);
        assert.equal(own.body.name, "Ana Pérez");
        assert.equal(own.body.role, MEMBER);
        const ownLector = await app.call("PATCH", `/api/v1/usuarios/${lector.user.id}`, lector, { name: "Lola" });
        assert.equal(ownLector.status, 200);

        const byAdmin = await app.call("PATCH", path, admin, { email: "Ana.Nueva@Example.test" });
        assert.equal(byAdmin.status, 200);
        assert.equal(byAdmin.body.email, "ana.nueva@example.test");

        for (const body of [
            { role: HOUSEHOLD_ADMIN },
            { password: "nueva-clave-1" },
            {},
            { name: "" },
            { email: "x" },
        ]) {
            assert.equal((await app.call("PATCH", path, admin, body)).status, 400, JSON.stringify(body));
        }
        const stored = await app.repos.userRepository.findById(ana.user.id);
        assert.ok(stored);
        assert.equal(stored.role, MEMBER);
        assert.equal(stored.passwordHash, ana.user.passwordHash);
    });
});

void test("editar a otro usuario sin ser administrador da 403 exista o no; un correo repetido da 409; un id desconocido 404", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN, "admin@example.test");
        const ana = await app.actor(MEMBER, "ana@example.test");
        const beto = await app.actor(MEMBER, "beto@example.test");

        assert.equal((await app.call("PATCH", `/api/v1/usuarios/${beto.user.id}`, ana, { name: "X" })).status, 403);
        assert.equal((await app.call("PATCH", `/api/v1/usuarios/${randomUUID()}`, ana, { name: "X" })).status, 403);
        assert.equal((await app.call("PATCH", "/api/v1/usuarios/1", ana, { name: "X" })).status, 403);
        const clash = await app.call("PATCH", `/api/v1/usuarios/${ana.user.id}`, ana, { email: "beto@example.test" });
        assert.equal(clash.status, 409);
        assert.equal((await app.call("PATCH", `/api/v1/usuarios/${randomUUID()}`, admin, { name: "X" })).status, 404);
        assert.equal((await app.call("PATCH", "/api/v1/usuarios/1", admin, { name: "X" })).status, 404);
        assert.equal(
            (await app.call("PATCH", `/api/v1/usuarios/${ana.user.id}`, undefined, { name: "X" })).status,
            401,
        );
    });
});

void test("borrar un usuario limpio responde 204, lo elimina y su token deja de valer con 401", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const ana = await app.actor(MEMBER);
        const path = `/api/v1/usuarios/${ana.user.id}`;
        assert.equal((await app.call("GET", "/api/v1/auth/me", ana)).status, 200);

        assert.equal((await app.call("DELETE", path, admin)).status, 204);
        assert.equal(await app.repos.userRepository.findById(ana.user.id), null);
        assert.equal((await app.call("GET", "/api/v1/auth/me", ana)).status, 401);
        assert.equal((await app.call("DELETE", path, admin)).status, 404);
        assert.equal((await app.call("DELETE", "/api/v1/usuarios/1", admin)).status, 404);
    });
});

void test("borrar usuarios es solo del administrador: 403 a Miembro y Lector, 401 sin token", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor(MEMBER);
        const lector = await app.actor(READER);
        const path = `/api/v1/usuarios/${ana.user.id}`;
        assert.equal((await app.call("DELETE", path, ana)).status, 403);
        assert.equal((await app.call("DELETE", path, lector)).status, 403);
        assert.equal((await app.call("DELETE", path)).status, 401);
    });
});

void test("un administrador no puede borrarse a sí mismo ni borrar al último administrador", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const otro = await app.actor(HOUSEHOLD_ADMIN);
        assert.equal((await app.call("DELETE", `/api/v1/usuarios/${admin.user.id}`, admin)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/usuarios/${otro.user.id}`, admin)).status, 204);
        const sinAdmin = await app.actor(HOUSEHOLD_ADMIN);
        await app.repos.userRepository.delete(admin.user.id);
        assert.equal((await app.call("DELETE", `/api/v1/usuarios/${sinAdmin.user.id}`, sinAdmin)).status, 409);
    });
});

void test("borrar un usuario referenciado da 409 por cada tipo de dependiente, incluso eliminados", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const dueño = await app.actor();
        const gastador = await app.actor();
        const participante = await app.actor();
        const deudor = await app.actor();
        const acreedor = await app.actor();
        const miembro = await app.actor();
        const conCuenta = await app.actor();
        const group = await app.seedGroup(dueño.user, [
            [gastador.user, GroupRole.MEMBER],
            [participante.user, GroupRole.MEMBER],
            [deudor.user, GroupRole.MEMBER],
            [acreedor.user, GroupRole.MEMBER],
            [miembro.user, GroupRole.READER],
        ]);
        const expense = await app.seedExpense({
            group,
            paidBy: gastador.user,
            split: [[participante.user, 300]],
        });
        const settlement = await app.seedSettlement({ group, from: deudor.user, to: acreedor.user });
        await app.repos.accountRepository.save(
            Account.create({ id: randomUUID(), userId: conCuenta.user.id, name: "Débito", type: AccountType.DEBIT }),
        );

        const remove = async (actor: { user: { id: string } }): Promise<number> =>
            (await app.call("DELETE", `/api/v1/usuarios/${actor.user.id}`, admin)).status;
        for (const who of [dueño, gastador, participante, deudor, acreedor, miembro, conCuenta]) {
            assert.equal(await remove(who), 409);
        }

        await app.repos.expenseParticipationRepository.softDeleteByExpense(expense.id, new Date());
        await app.repos.expenseRepository.softDelete(expense.id, new Date());
        await app.repos.settlementRepository.softDelete(settlement.id, new Date());
        for (const who of [gastador, participante, deudor, acreedor]) {
            assert.equal(await remove(who), 409);
        }
        await app.repos.groupMembershipRepository.remove(group.id, miembro.user.id);
        assert.equal(await remove(miembro), 204);
    });
});

void test("los métodos no admitidos de usuarios autorizan primero y responden 405 con Allow", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(HOUSEHOLD_ADMIN);
        const member = await app.actor(MEMBER);
        const path = `/api/v1/usuarios/${admin.user.id}`;
        const reply = await app.call("PUT", path, admin, {});
        assert.equal(reply.status, 405);
        assert.equal(reply.headers.get("allow"), "GET, HEAD, PATCH, DELETE");
        assert.equal((await app.call("PUT", path, member, {})).status, 403);
        assert.equal((await app.call("PUT", path)).status, 401);
        const collection = await app.call("DELETE", "/api/v1/usuarios", admin);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
    });
});
