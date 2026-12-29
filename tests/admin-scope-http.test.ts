import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import type { ICrossBalanceRepository } from "../src/domain/repositories/cross-balance-repository.js";
import type { IGroupRepository } from "../src/domain/repositories/group-repository.js";
import { rows, startEntitiesApp } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";

async function withApp(body: (app: EntitiesApp) => Promise<void>): Promise<void> {
    const app = await startEntitiesApp();
    try {
        await body(app);
    } finally {
        await app.close();
    }
}

async function world(app: EntitiesApp) {
    const owner = await app.actor();
    const member = await app.actor();
    const stranger = await app.actor();
    const admin = await app.actor(UserRole.SYSTEM_ADMIN);
    const group = await app.seedGroup(owner.user, [[member.user, GroupRole.MEMBER]]);
    const expense = await app.seedExpense({ group, paidBy: owner.user });
    const settlement = await app.seedSettlement({ group, from: member.user, to: owner.user });
    return { owner, member, stranger, admin, group, expense, settlement };
}

const reply = ({ status, body }: Reply) => ({ status, body });

void test("R1/R4/R5/R6/R7: el administrador ajeno recibe exactamente lo mismo que cualquier ajeno", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const id = w.group.id;
        const missing = randomUUID();
        const categoryId = await app.firstCategoryId();
        const requests: [string, string, unknown?][] = [
            ...[id, missing].flatMap((group): [string, string, unknown?][] => [
                ["GET", `/api/v1/grupohogares/${group}`],
                ["PATCH", `/api/v1/grupohogares/${group}`, { name: "Otra" }],
                ["DELETE", `/api/v1/grupohogares/${group}`],
                ["GET", `/api/v1/grupohogares/${group}/miembros`],
                ["GET", `/api/v1/grupohogares/${group}/invitaciones`],
                ["POST", `/api/v1/grupohogares/${group}/invitaciones`, {}],
                ["GET", `/api/v1/grupos/${group}/balance`],
                ["GET", `/api/v1/grupos/${group}/balances`],
                ["GET", `/api/v1/grupos/${group}/deudas`],
                ["GET", `/api/v1/grupos/${group}/libreta`],
                ["GET", `/api/v1/grupos/${group}/resumen`],
                ["GET", `/api/v1/grupos/${group}/mi-parte`],
                ["GET", `/api/v1/gastos?grupo=${group}`],
                ["GET", `/api/v1/liquidaciones?grupo=${group}`],
                ["GET", `/api/v1/presupuestos?grupo=${group}`],
                ["GET", `/api/v1/prestamos?grupo=${group}`],
                ["GET", `/api/v1/inversiones?grupo=${group}`],
                ["GET", `/api/v1/listas-compras?grupo=${group}`],
                ["GET", `/api/v1/deudas-hogar?grupo=${group}`],
                ["GET", `/api/v1/eventos?grupo=${group}`],
                [
                    "POST",
                    "/api/v1/gastos",
                    { groupId: group, categoryId, description: "x", amountInCents: 1, split: [] },
                ],
            ]),
            ...[w.expense.id, missing, "1"].map((expense): [string, string] => ["GET", `/api/v1/gastos/${expense}`]),
            ...[w.settlement.id, missing].map((entry): [string, string] => ["GET", `/api/v1/liquidaciones/${entry}`]),
            ["GET", `/api/v1/prestamos/${missing}`],
            ["GET", `/api/v1/inversiones/${missing}`],
            ["GET", `/api/v1/listas-compras/${missing}`],
            ["GET", `/api/v1/deudas-hogar/${missing}`],
        ];
        for (const [method, path, body] of requests) {
            const asStranger = await app.call(method, path, w.stranger, body);
            const asAdmin = await app.call(method, path, w.admin, body);
            assert.deepEqual(reply(asAdmin), reply(asStranger), `${method} ${path}`);
            assert.ok([400, 403, 422].includes(asAdmin.status), `${method} ${path}: ${String(asAdmin.status)}`);
        }
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${id}`, w.owner)).body.name, "Casa");
        assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${id}`, w.owner)).body.total, 1);
    });
});

for (const [groupRole, canWrite] of [
    [GroupRole.READER, false],
    [GroupRole.MEMBER, true],
] as const) {
    void test(`R2: un administrador del sistema ${groupRole} del hogar no gestiona ni toca lo ajeno`, async () => {
        await withApp(async (app) => {
            const w = await world(app);
            const group = await app.seedGroup(w.owner.user, [[w.admin.user, groupRole]]);
            const expense = await app.seedExpense({ group, paidBy: w.owner.user });
            const path = `/api/v1/grupohogares/${group.id}`;
            assert.equal((await app.call("GET", path, w.admin)).status, 200);
            assert.equal((await app.call("PATCH", path, w.admin, { name: "Mia" })).status, 403);
            assert.equal(
                (await app.call("PATCH", `/api/v1/gastos/${expense.id}`, w.admin, { description: "y" })).status,
                403,
            );
            const own = await app.call("POST", "/api/v1/gastos/repartir", w.admin, {
                groupId: group.id,
                categoryId: await app.firstCategoryId(),
                description: "propio",
                amountInCents: 10,
                splitType: "equal",
                participants: [{ userId: w.admin.user.id }],
            });
            assert.equal(own.status, canWrite ? 201 : 403, JSON.stringify(own.body));
        });
    });
}

void test("R2: un administrador del sistema que es GROUP_ADMIN gestiona ese hogar", async () => {
    await withApp(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const group = await app.seedGroup(admin.user);
        const patched = await app.call("PATCH", `/api/v1/grupohogares/${group.id}`, admin, { name: "Mia" });
        assert.equal(patched.status, 200);
    });
});

void test("R3: el listado del administrador trae y cuenta solo sus hogares", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        assert.deepEqual([(await app.call("GET", "/api/v1/grupohogares", w.admin)).body.total, 0], [0, 0]);
        const mine = await app.seedGroup(w.admin.user);
        const list = await app.call("GET", "/api/v1/grupohogares?limit=1", w.admin);
        assert.deepEqual([list.body.total, list.body.totalPages], [1, 1]);
        assert.deepEqual(
            rows(list.body).map((row) => row.id),
            [mine.id],
        );
    });
});

void test("R8: ninguna petición de un administrador ajeno bloquea el hogar", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const locked: string[] = [];
        const groups: IGroupRepository = app.repos.groupRepository;
        groups.lockForUpdate = (id) => {
            locked.push(id);
            return Promise.resolve();
        };
        const balances: ICrossBalanceRepository = app.repos.crossBalanceRepository;
        const lockGroup = balances.lockGroup.bind(balances);
        balances.lockGroup = (id) => {
            locked.push(id);
            return lockGroup(id);
        };
        const writes: [string, string, unknown?][] = [
            ["PATCH", `/api/v1/gastos/${w.expense.id}`, { description: "y" }],
            ["DELETE", `/api/v1/gastos/${w.expense.id}`],
            ["PATCH", `/api/v1/grupohogares/${w.group.id}`, { name: "y" }],
            ["DELETE", `/api/v1/grupohogares/${w.group.id}`],
            [
                "POST",
                "/api/v1/participaciongastos",
                { expenseId: w.expense.id, userId: w.member.user.id, amountInCents: 1 },
            ],
        ];
        for (const [method, path, body] of writes) {
            assert.equal((await app.call(method, path, w.admin, body)).status, 403, `${method} ${path}`);
        }
        assert.deepEqual(locked, []);
    });
});

void test("R9/R10: eventos y bitácora del administrador no incluyen hogares ajenos", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const categoryId = await app.firstCategoryId();
        const spend = async (who: Actor, description: string): Promise<string> => {
            const home = await app.call("POST", "/api/v1/grupohogares", who, { name: description });
            const groupId = String(home.body.id);
            const created = await app.call("POST", "/api/v1/gastos", who, {
                groupId,
                categoryId,
                description,
                amountInCents: 100,
                split: [{ userId: who.user.id, amountInCents: 100 }],
            });
            assert.equal(created.status, 201, JSON.stringify(created.body));
            return groupId;
        };
        const foreign = await spend(w.owner, "ajeno-secreto");
        const mine = await spend(w.admin, "propio");
        await app.call("PATCH", `/api/v1/usuarios/${w.stranger.user.id}/rol`, w.admin, { role: "READER" });

        for (const path of ["/api/v1/eventos", "/api/v1/bitacora"]) {
            const all = await app.call("GET", `${path}?limit=100`, w.admin);
            assert.equal(all.status, 200);
            const text = JSON.stringify(all.body);
            assert.ok(!text.includes(foreign) && !text.includes("ajeno-secreto"), path);
            assert.ok(text.includes(mine), path);
            assert.equal(all.body.total, rows(all.body).length);
        }
        const audit = await app.call("GET", "/api/v1/bitacora?limit=100", w.admin);
        assert.ok(rows(audit.body).some((entry) => entry.action === "user.role_changed"));
        for (const query of [`actorId=${w.owner.user.id}`, `actor=${w.owner.user.id}`, "accion=expense.created"]) {
            const filtered = await app.call("GET", `/api/v1/bitacora?${query}`, w.admin);
            if (filtered.status === 200) assert.ok(!JSON.stringify(filtered.body).includes(foreign), query);
        }
    });
});

void test("R11: el administrador cambia el nombre ajeno pero no el correo", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const path = `/api/v1/usuarios/${w.member.user.id}`;
        const rejected = await app.call("PATCH", path, w.admin, { name: "Nuevo", email: "toma@example.test" });
        assert.equal(rejected.status, 403);
        assert.equal((rejected.body.error as { code: string }).code, "forbidden");
        const taken = await app.call("PATCH", path, w.admin, { email: w.owner.user.email.toString() });
        assert.equal(taken.status, 403);
        const kept = await app.repos.userRepository.findById(w.member.user.id);
        assert.deepEqual([kept?.name, kept?.email.toString()], [w.member.user.name, w.member.user.email.toString()]);

        const same = await app.call("PATCH", path, w.admin, {
            name: "Nuevo",
            email: w.member.user.email.toString().toUpperCase(),
        });
        assert.deepEqual([same.status, same.body.name], [200, "Nuevo"]);
        const own = await app.call("PATCH", `/api/v1/usuarios/${w.admin.user.id}`, w.admin, {
            email: "otro@example.test",
            currentPassword: "Incorrecta99",
        });
        assert.notEqual(own.status, 403);
    });
});

const demote = (app: EntitiesApp, admin: Actor, target: Actor) =>
    app.call("PATCH", `/api/v1/usuarios/${target.user.id}/rol`, admin, { role: "READER" });

const roleOf = async (app: EntitiesApp, who: Actor) => (await app.repos.userRepository.findById(who.user.id))?.role;

void test("D6: no pasa a Lector quien es el único administrador de un hogar, aunque sea el único miembro", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const solo = await app.actor();
        await app.seedGroup(solo.user);
        for (const target of [w.owner, solo]) {
            const rejected = await demote(app, w.admin, target);
            assert.deepEqual([rejected.status, (rejected.body.error as { code: string }).code], [409, "conflict"]);
            assert.equal(await roleOf(app, target), UserRole.MEMBER);
        }
        assert.equal((await demote(app, w.admin, w.member)).status, 200);
    });
});

void test("D6: con otro administrador efectivo, o con el hogar eliminado, sí pasa a Lector", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const second = await app.actor();
        const shared = await app.seedGroup(second.user, [[w.member.user, GroupRole.GROUP_ADMIN]]);
        assert.equal((await demote(app, w.admin, second)).status, 200);
        assert.equal((await demote(app, w.admin, w.member)).status, 409, "el otro administrador ya es Lector");
        await app.repos.groupRepository.softDelete(shared.id, new Date());
        assert.equal((await demote(app, w.admin, w.member)).status, 200);
    });
});

void test("R17: en un hogar sin administrador efectivo los miembros conservan lo suyo y nadie gestiona", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        await app.repos.userRepository.save(w.owner.user.withRole(UserRole.READER));
        const path = `/api/v1/grupohogares/${w.group.id}`;
        assert.equal((await app.call("GET", path, w.member)).status, 200);
        assert.equal((await app.call("PATCH", path, w.member, { name: "x" })).status, 403);
        assert.equal((await app.call("PATCH", path, w.admin, { name: "x" })).status, 403);
        assert.equal((await app.call("DELETE", `${path}/miembros/${w.member.user.id}`, w.member)).status, 409);

        const clean = await app.seedGroup(w.owner.user, [[w.member.user, GroupRole.MEMBER]]);
        const recorded = await app.call("POST", "/api/v1/gastos", w.member, {
            groupId: clean.id,
            categoryId: await app.firstCategoryId(),
            description: "Pan",
            amountInCents: 100,
            split: [{ userId: w.member.user.id, amountInCents: 100 }],
        });
        assert.equal(recorded.status, 201);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(recorded.body.id)}`, w.member)).status, 204);
        const leave = `/api/v1/grupohogares/${clean.id}/miembros/${w.member.user.id}`;
        assert.equal((await app.call("DELETE", leave, w.member)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${clean.id}`, w.member)).status, 403);
    });
});

void test("H1: un GROUP_ADMIN Lector no cuenta; el único efectivo no sale, no se degrada ni borra su cuenta", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const reader = await app.actor(UserRole.READER);
        const group = await app.seedGroup(w.owner.user, [[reader.user, GroupRole.GROUP_ADMIN]]);
        const members = `/api/v1/grupohogares/${group.id}/miembros`;
        const own = `${members}/${w.owner.user.id}`;

        assert.equal((await app.call("DELETE", own, w.owner)).status, 409);
        assert.equal((await app.call("PATCH", own, w.owner, { role: "MEMBER" })).status, 409);
        const deleted = await app.call("DELETE", `/api/v1/usuarios/${w.owner.user.id}`, w.admin);
        assert.equal(deleted.status, 409);
        assert.match(JSON.stringify(deleted.body), /last_group_admin/);
        const kept = await app.repos.groupMembershipRepository.find(group.id, w.owner.user.id);
        assert.equal(kept?.role, GroupRole.GROUP_ADMIN);
        assert.equal((await app.repos.userRepository.findById(w.owner.user.id))?.isDeleted(), false);

        assert.equal((await app.call("DELETE", `${members}/${reader.user.id}`, w.owner)).status, 204);
    });
});

void test("H1: con otro administrador efectivo se sale; quien está solo en un hogar puede borrar su cuenta", async () => {
    await withApp(async (app) => {
        const w = await world(app);
        const other = await app.actor();
        const group = await app.seedGroup(w.owner.user, [[other.user, GroupRole.GROUP_ADMIN]]);
        const own = `/api/v1/grupohogares/${group.id}/miembros/${w.owner.user.id}`;
        assert.equal((await app.call("DELETE", own, w.owner)).status, 204);

        const alone = await app.actor();
        await app.seedGroup(alone.user);
        assert.equal((await app.call("DELETE", `/api/v1/usuarios/${alone.user.id}`, w.admin)).status, 204);
    });
});
