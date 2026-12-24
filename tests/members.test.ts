import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MemberEmailThrottle } from "../src/application/member-email-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { captureConsole } from "./support/auth-support.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";

const { GROUP_ADMIN, MEMBER, READER } = GroupRole;

void test("listar miembros muestra rol y fecha de ingreso a cualquier miembro y 403 a ajenos", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const lector = await app.actor();
        const ajeno = await app.actor();
        const group = await app.seedGroup(ana.user, [[lector.user, READER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const reply = await app.call("GET", path, lector);
        assert.equal(reply.status, 200);
        assert.equal(rows(reply.body).length, 2);
        assert.deepEqual(Object.keys(rows(reply.body)[0]).sort(), [
            "deleted",
            "email",
            "joinedAt",
            "name",
            "role",
            "userId",
        ]);
        for (const member of rows(reply.body)) {
            const account = [ana.user, lector.user].find((user) => user.id === member.userId);
            assert.deepEqual([member.name, member.email], [account?.name, account?.email.toString()]);
        }
        assert.deepEqual(
            rows(reply.body)
                .map((member) => member.role)
                .sort(),
            [GROUP_ADMIN, READER],
        );
        const denied = await app.call("GET", path, ajeno);
        assert.equal(denied.status, 403);
        assert.doesNotMatch(JSON.stringify(denied.body), /example\.test|Test User/);
        assert.equal((await app.call("GET", path)).status, 401);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${randomUUID()}/miembros`, ajeno)).status, 403);
    });
});

void test("agregar un miembro responde 201, usa MEMBER por defecto y solo lo permite el administrador del hogar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const carla = await app.actor();
        const dani = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const added = await app.call("POST", path, ana, { userId: carla.user.id });
        assert.equal(added.status, 201);
        assert.deepEqual(added.body.userId, carla.user.id);
        assert.equal(added.body.role, MEMBER);
        assert.deepEqual([added.body.name, added.body.email], [carla.user.name, carla.user.email.toString()]);
        const reader = await app.call("POST", path, ana, { userId: dani.user.id, role: READER });
        assert.equal(reader.body.role, READER);
        assert.equal((await app.call("POST", path, beto, { userId: dani.user.id })).status, 403);
    });
});

void test("agregar un miembro valida: 400 de forma, 422 usuario inexistente, 409 duplicado", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        for (const body of [
            {},
            { userId: "1" },
            { userId: beto.user.id, role: "BOSS" },
            { userId: beto.user.id, x: 1 },
        ]) {
            assert.equal((await app.call("POST", path, ana, body)).status, 400, JSON.stringify(body));
        }
        const missing = await app.call("POST", path, ana, { userId: randomUUID() });
        assert.equal(missing.status, 422);
        assert.equal(errorCode(missing), "unprocessable_entity");
        assert.equal((await app.call("POST", path, ana, { userId: beto.user.id })).status, 409);
    });
});

void test("agregar un miembro a un hogar eliminado da 422 y a uno inexistente 404 para el administrador global", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const group = await app.seedGroup(ana.user);
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal(
            (await app.call("POST", `/api/v1/grupohogares/${group.id}/miembros`, ana, { userId: beto.user.id })).status,
            422,
        );
        const unknown = `/api/v1/grupohogares/${randomUUID()}/miembros`;
        assert.equal((await app.call("POST", unknown, admin, { userId: beto.user.id })).status, 404);
    });
});

void test("cambiar el rol de un miembro responde 200 y rechaza degradar o quitar al último administrador", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, MEMBER]]);
        const base = `/api/v1/grupohogares/${group.id}/miembros`;

        const promoted = await app.call("PATCH", `${base}/${beto.user.id}`, ana, { role: GROUP_ADMIN });
        assert.equal(promoted.status, 200);
        assert.equal(promoted.body.role, GROUP_ADMIN);
        assert.deepEqual([promoted.body.name, promoted.body.email], [beto.user.name, beto.user.email.toString()]);
        const unchanged = await app.call("PATCH", `${base}/${beto.user.id}`, ana, { role: GROUP_ADMIN });
        assert.equal(unchanged.body.email, beto.user.email.toString());
        assert.equal((await app.call("PATCH", `${base}/${ana.user.id}`, beto, { role: READER })).status, 200);

        assert.equal((await app.call("PATCH", `${base}/${beto.user.id}`, beto, { role: MEMBER })).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, beto)).status, 409);
        assert.equal((await app.call("PATCH", `${base}/${beto.user.id}`, beto, { role: "BOSS" })).status, 400);
        assert.equal((await app.call("PATCH", `${base}/${randomUUID()}`, beto, { role: MEMBER })).status, 404);
        assert.equal((await app.call("PATCH", `${base}/1`, beto, { role: MEMBER })).status, 404);
    });
});

void test("un miembro puede abandonar el hogar y después ya no lo ve", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, READER]]);
        const base = `/api/v1/grupohogares/${group.id}`;

        assert.equal((await app.call("DELETE", `${base}/miembros/${ana.user.id}`, beto)).status, 403);
        assert.equal((await app.call("DELETE", `${base}/miembros/${beto.user.id}`, beto)).status, 204);
        assert.equal((await app.call("GET", base, beto)).status, 403);
        assert.equal((await app.call("DELETE", `${base}/miembros/${beto.user.id}`, ana)).status, 404);
    });
});

void test("quitar a un miembro con gastos pagados, participaciones o liquidaciones activos responde 409", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const carla = await app.actor();
        const dani = await app.actor();
        const group = await app.seedGroup(ana.user, [
            [beto.user, MEMBER],
            [carla.user, MEMBER],
            [dani.user, MEMBER],
        ]);
        const base = `/api/v1/grupohogares/${group.id}/miembros`;
        const expense = await app.seedExpense({ group, paidBy: beto.user, split: [[carla.user, 400]] });
        const settlement = await app.seedSettlement({ group, from: carla.user, to: dani.user });

        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `${base}/${dani.user.id}`, ana)).status, 409);

        assert.equal((await app.call("DELETE", `/api/v1/gastos/${expense.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${beto.user.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 409);
        assert.equal((await app.call("DELETE", `/api/v1/liquidacionpagos/${settlement.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${carla.user.id}`, ana)).status, 204);
        assert.equal((await app.call("DELETE", `${base}/${dani.user.id}`, ana)).status, 204);
    });
});

void test("los métodos no admitidos de miembros autorizan primero y responden 405 con Allow", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const collection = await app.call("DELETE", `/api/v1/grupohogares/${group.id}/miembros`, ana);
        assert.equal(collection.status, 405);
        assert.equal(collection.headers.get("allow"), "GET, HEAD, POST");
        const item = await app.call("GET", `/api/v1/grupohogares/${group.id}/miembros/${ana.user.id}`, ana);
        assert.equal(item.status, 405);
        assert.equal(item.headers.get("allow"), "PATCH, DELETE");
    });
});

async function verified(app: EntitiesApp, email?: string, role?: UserRole): Promise<Actor> {
    const actor = await app.actor(role, email);
    await app.repos.userRepository.save(actor.user.verifyEmail(new Date()));
    return actor;
}

const rejection = (reply: Reply): unknown => (reply.body.error as { details?: unknown[] }).details?.[0];

void test("agregar por correo normaliza mayúsculas y espacios y responde el miembro con nombre y correo", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const carla = await verified(app, "carla@example.test");
        const group = await app.seedGroup(ana.user);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const added = await app.call("POST", path, ana, { email: "  CARLA@Example.TEST ", role: READER });
        assert.equal(added.status, 201);
        assert.deepEqual(
            { ...added.body, joinedAt: undefined },
            {
                userId: carla.user.id,
                name: carla.user.name,
                email: "carla@example.test",
                deleted: false,
                role: READER,
                joinedAt: undefined,
            },
        );
        assert.equal((await app.repos.groupMembershipRepository.find(group.id, carla.user.id))?.role, READER);
    });
});

void test("agregar por correo distingue en el 422 el correo sin cuenta del correo sin confirmar", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const pending = await app.actor(undefined, "pendiente@example.test");
        const group = await app.seedGroup(ana.user);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        const unknown = await app.call("POST", path, ana, { email: "nadie@example.test" });
        const unverified = await app.call("POST", path, ana, { email: "pendiente@example.test" });
        assert.deepEqual([unknown.status, errorCode(unknown)], [422, "member_not_addable"]);
        assert.deepEqual([unverified.status, errorCode(unverified)], [422, "member_not_addable"]);
        assert.deepEqual(rejection(unknown), {
            field: "email",
            reason: "user_not_found",
            message: "Este usuario no existe",
        });
        assert.deepEqual(rejection(unverified), {
            field: "email",
            reason: "email_not_verified",
            message: "Este usuario aún no ha confirmado su correo",
        });
        assert.equal(await app.repos.groupMembershipRepository.find(group.id, pending.user.id), null);
    });
});

void test("agregar por correo a quien ya es miembro responde 409, confirmado o no", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor(undefined, "beto@example.test");
        const carla = await verified(app, "carla@example.test");
        const group = await app.seedGroup(ana.user, [
            [beto.user, MEMBER],
            [carla.user, MEMBER],
        ]);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        for (const email of ["beto@example.test", "carla@example.test"]) {
            const reply = await app.call("POST", path, ana, { email });
            assert.deepEqual([reply.status, errorCode(reply)], [409, "conflict"], email);
        }
    });
});

void test("el alta exige exactamente uno de userId o email bien formado y el alta por userId no pide correo confirmado", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user);
        const path = `/api/v1/grupohogares/${group.id}/miembros`;

        for (const body of [
            { userId: beto.user.id, email: "beto@example.test" },
            { role: MEMBER },
            { email: "no-es-correo" },
            { email: `${"a".repeat(250)}@example.test` },
        ]) {
            const reply = await app.call("POST", path, ana, body);
            assert.deepEqual([reply.status, errorCode(reply)], [400, "invalid_request"], JSON.stringify(body));
        }
        assert.equal((await app.call("POST", path, ana, { userId: beto.user.id })).status, 201);
    });
});

void test("sin permiso no se consulta el correo ni se consume límite; al excederlo responde 429 sin consultar la cuenta", async () => {
    const throttle = new MemberEmailThrottle(new MemoryLoginAttemptStore(), { maxPerUser: 2, maxPerIp: 60 });
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const lector = await app.actor();
            const ajeno = await app.actor();
            const carla = await app.actor();
            const group = await app.seedGroup(ana.user, [
                [beto.user, MEMBER],
                [lector.user, READER],
            ]);
            const path = `/api/v1/grupohogares/${group.id}/miembros`;
            let lookups = 0;
            const original = app.repos.userRepository.findByEmail.bind(app.repos.userRepository);
            app.repos.userRepository.findByEmail = (email) => {
                lookups += 1;
                return original(email);
            };
            const body = { email: "nadie@example.test" };

            for (const actor of [beto, lector, ajeno]) {
                for (let attempt = 0; attempt < 3; attempt += 1)
                    assert.equal((await app.call("POST", path, actor, body)).status, 403);
            }
            assert.equal(lookups, 0);

            assert.equal((await app.call("POST", path, ana, body)).status, 422);
            assert.equal((await app.call("POST", path, ana, body)).status, 422);
            const limited = await app.call("POST", path, ana, body);
            assert.deepEqual([limited.status, errorCode(limited)], [429, "too_many_requests"]);
            assert.ok(Number(limited.headers.get("retry-after")) > 0);
            assert.equal(lookups, 2);
            assert.equal((await app.call("POST", path, ana, { userId: carla.user.id })).status, 201);
        },
        { memberEmailThrottle: throttle },
    );
});

void test("agregar por correo a un hogar eliminado da 422 y a uno inexistente 404 para el administrador global", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const group = await app.seedGroup(ana.user);
        await app.repos.groupRepository.softDelete(group.id, new Date());
        const body = { email: "nadie@example.test" };

        const deleted = await app.call("POST", `/api/v1/grupohogares/${group.id}/miembros`, ana, body);
        assert.deepEqual([deleted.status, errorCode(deleted)], [422, "unprocessable_entity"]);
        const unknown = await app.call("POST", `/api/v1/grupohogares/${randomUUID()}/miembros`, admin, body);
        assert.equal(unknown.status, 404);
    });
});

void test("los logs del alta por correo no contienen el correo enviado", async () => {
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            await verified(app, "secreto@example.test");
            const group = await app.seedGroup(ana.user);
            const path = `/api/v1/grupohogares/${group.id}/miembros`;
            const capture = captureConsole();
            try {
                await app.call("POST", path, ana, { email: "secreto@example.test" });
                await app.call("POST", path, ana, { email: "secreto@example.test" });
                await app.call("POST", path, ana, { email: "ausente@example.test" });
                await new Promise((resolve) => setTimeout(resolve, 50));
            } finally {
                capture.restore();
            }
            assert.match(capture.output(), /miembros/);
            assert.doesNotMatch(capture.output(), /secreto@|ausente@/i);
        },
        { requestLogging: true },
    );
});

void test("el límite por IP del alta por correo usa la IP del cliente", async () => {
    const throttle = new MemberEmailThrottle(new MemoryLoginAttemptStore(), { maxPerUser: 20, maxPerIp: 1 });
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const attempt = async (owner: Actor, ip: string): Promise<number> => {
                const group = await app.seedGroup(owner.user);
                const reply = await app.call(
                    "POST",
                    `/api/v1/grupohogares/${group.id}/miembros`,
                    owner,
                    { email: "nadie@example.test" },
                    { "x-forwarded-for": ip },
                );
                return reply.status;
            };

            assert.equal(await attempt(ana, "203.0.113.1"), 422);
            assert.equal(await attempt(beto, "203.0.113.1"), 429);
            assert.equal(await attempt(beto, "203.0.113.2"), 422);
        },
        { memberEmailThrottle: throttle, trustProxy: 1 },
    );
});
