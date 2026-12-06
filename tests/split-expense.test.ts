import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";

const SPLIT = "/api/v1/gastos/repartir";

async function household(app: EntitiesApp) {
    const [ana, beto, carla, lector, ajeno] = [
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
        await app.actor(),
    ];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const common = (extra: Body = {}): Body => ({
        groupId: group.id,
        categoryId,
        description: "Cena",
        amountInCents: 100,
        date: "2026-05-01T10:00:00.000Z",
        ...extra,
    });
    const equal = (users: Actor[], extra: Body = {}): Body =>
        common({ splitType: "equal", participants: users.map((u) => ({ userId: u.user.id })), ...extra });
    const split = (who: Actor | undefined, body: unknown): Promise<Reply> => app.call("POST", SPLIT, who, body);
    const balance = async (): Promise<number[]> => {
        const reply = await app.call("GET", `/api/v1/grupos/${group.id}/balance`, ana);
        return rows(reply.body).map((entry) => entry.amountInCents as number);
    };
    const expenses = async (): Promise<Body[]> =>
        rows((await app.call("GET", `/api/v1/gastos?grupo=${group.id}`, ana)).body);
    return { ana, beto, carla, lector, ajeno, group, categoryId, common, equal, split, balance, expenses };
}

const shares = (body: Body): [string, number][] =>
    (body.participations as Body[]).map((p) => [p.userId as string, p.amountInCents as number]);

void test("R1/R2: equal reparte 100 entre tres en 34, 33, 33 y registra el gasto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, equal, split, balance, expenses } = await household(app);
        const reply = await split(ana, equal([ana, beto, carla]));
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(shares(reply.body), [
            [ana.user.id, 34],
            [beto.user.id, 33],
            [carla.user.id, 33],
        ]);
        assert.equal(reply.body.amountInCents, 100);
        assert.equal(reply.body.paidBy, ana.user.id);
        assert.equal(reply.body.splitType, undefined);
        assert.deepEqual((await balance()).sort(), [33, 33]);
        assert.equal((await expenses()).length, 1);
    });
});

void test("R1/R2: percentage, shares y exact calculan las participaciones en centavos", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, common, split } = await household(app);
        const pct = await split(
            ana,
            common({
                amountInCents: 101,
                splitType: "percentage",
                participants: [
                    { userId: ana.user.id, basisPoints: 5000 },
                    { userId: beto.user.id, basisPoints: 3000 },
                    { userId: carla.user.id, basisPoints: 2000 },
                ],
            }),
        );
        assert.equal(pct.status, 201);
        assert.deepEqual(shares(pct.body), [
            [ana.user.id, 51],
            [beto.user.id, 30],
            [carla.user.id, 20],
        ]);
        const sh = await split(
            ana,
            common({
                amountInCents: 10,
                splitType: "shares",
                participants: [
                    { userId: ana.user.id, shares: 2 },
                    { userId: beto.user.id, shares: 1 },
                    { userId: carla.user.id, shares: 1 },
                ],
            }),
        );
        assert.equal(sh.status, 201);
        assert.deepEqual(shares(sh.body), [
            [ana.user.id, 5],
            [beto.user.id, 3],
            [carla.user.id, 2],
        ]);
        const exact = await split(
            ana,
            common({
                splitType: "exact",
                participants: [
                    { userId: ana.user.id, amountInCents: 99 },
                    { userId: beto.user.id, amountInCents: 1 },
                ],
            }),
        );
        assert.equal(exact.status, 201);
        assert.deepEqual(shares(exact.body), [
            [ana.user.id, 99],
            [beto.user.id, 1],
        ]);
    });
});

void test("R6: el gasto creado por repartir es indistinguible del de POST /gastos con el split calculado", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, equal, common, split, balance, expenses } = await household(app);
        const viaSplit = await split(ana, equal([ana, beto, carla]));
        const viaPost = await app.call(
            "POST",
            "/api/v1/gastos",
            ana,
            common({
                split: [
                    { userId: ana.user.id, amountInCents: 34 },
                    { userId: beto.user.id, amountInCents: 33 },
                    { userId: carla.user.id, amountInCents: 33 },
                ],
            }),
        );
        assert.equal(viaPost.status, 201);
        const normalize = (body: Body) => ({
            ...body,
            id: undefined,
            folio: undefined,
            createdAt: undefined,
            updatedAt: undefined,
            participations: (body.participations as Body[]).map((p) => ({
                ...p,
                id: undefined,
                expenseId: undefined,
                createdAt: undefined,
                updatedAt: undefined,
            })),
        });
        assert.deepEqual(normalize(viaSplit.body), normalize(viaPost.body));
        assert.deepEqual(Object.keys(viaSplit.body), Object.keys(viaPost.body));
        assert.deepEqual((await balance()).sort(), [66, 66]);
        assert.equal((await expenses()).length, 2);
    });
});

void test("R1: el pagador puede no figurar y paidBy ajeno con permiso de gestion es 201", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, equal, split, balance } = await household(app);
        const reply = await split(ana, equal([beto, carla], { paidBy: beto.user.id }));
        assert.equal(reply.status, 201);
        assert.equal(reply.body.paidBy, beto.user.id);
        assert.deepEqual(shares(reply.body), [
            [beto.user.id, 50],
            [carla.user.id, 50],
        ]);
        assert.deepEqual(await balance(), [50]);
    });
});

void test("R1: cuerpos invalidos responden 400 invalid_request y no escriben", async () => {
    await withEntities(async (app) => {
        const { ana, beto, common, equal, split, balance, expenses } = await household(app);
        const user = (id: string) => ({ userId: id });
        const many = Array.from({ length: 201 }, () => user(randomUUID()));
        const cases: [string, unknown][] = [
            ["vacio", {}],
            ["clave desconocida", equal([ana], { extra: 1 })],
            [
                "campo ajeno al tipo en equal",
                common({ splitType: "equal", participants: [{ ...user(ana.user.id), shares: 1 }] }),
            ],
            [
                "campo ajeno al tipo en percentage",
                common({
                    splitType: "percentage",
                    participants: [{ ...user(ana.user.id), basisPoints: 10000, shares: 1 }],
                }),
            ],
            ["basisPoints faltante", common({ splitType: "percentage", participants: [user(ana.user.id)] })],
            ["splitType desconocido", common({ splitType: "weird", participants: [user(ana.user.id)] })],
            ["splitType ausente", common({ participants: [user(ana.user.id)] })],
            ["duplicados", equal([ana, ana])],
            ["0 participantes", equal([])],
            ["201 participantes", common({ splitType: "equal", participants: many })],
            [
                "basisPoints 0",
                common({ splitType: "percentage", participants: [{ ...user(ana.user.id), basisPoints: 0 }] }),
            ],
            [
                "basisPoints 10001",
                common({ splitType: "percentage", participants: [{ ...user(ana.user.id), basisPoints: 10001 }] }),
            ],
            ["shares 0", common({ splitType: "shares", participants: [{ ...user(ana.user.id), shares: 0 }] })],
            ["shares 1001", common({ splitType: "shares", participants: [{ ...user(ana.user.id), shares: 1001 }] })],
            ["monto decimal", equal([ana], { amountInCents: 10.5 })],
            ["monto 0", equal([ana], { amountInCents: 0 })],
            ["userId mal formado", common({ splitType: "equal", participants: [{ userId: "no-uuid" }] })],
            [
                "exact con monto 0",
                common({ splitType: "exact", participants: [{ ...user(beto.user.id), amountInCents: 0 }] }),
            ],
            ["participants no es arreglo", common({ splitType: "equal", participants: "x" })],
        ];
        for (const [name, payload] of cases) {
            const reply = await split(ana, payload);
            assert.equal(reply.status, 400, name);
            assert.equal(errorCode(reply), "invalid_request", name);
        }
        assert.deepEqual(await balance(), []);
        assert.deepEqual(await expenses(), []);
    });
});

void test("R4: sin token 401 (gana a la validacion) y token falso 401", async () => {
    await withEntities(async (app) => {
        const { ana, equal, split } = await household(app);
        assert.equal((await split(undefined, {})).status, 401);
        assert.equal((await split(undefined, equal([ana]))).status, 401);
        const forged: Actor = { user: ana.user, token: "abc.def.ghi" };
        assert.equal((await split(forged, equal([ana]))).status, 401);
    });
});

void test("R4: 403 al rol global lector (antes de validar), lector del hogar, no miembro y paidBy ajeno sin gestion", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, ajeno, equal, split, balance, expenses } = await household(app);
        const globalReader = await app.actor(UserRole.READER);
        assert.equal((await split(globalReader, {})).status, 403);
        assert.equal((await split(globalReader, equal([ana]))).status, 403);
        assert.equal((await split(lector, equal([lector]))).status, 403);
        assert.equal((await split(ajeno, equal([ajeno]))).status, 403);
        assert.equal((await split(ajeno, equal([ajeno], { groupId: randomUUID() }))).status, 403);
        const badPercentages = {
            ...equal([ajeno]),
            splitType: "percentage",
            participants: [{ userId: ajeno.user.id, basisPoints: 1 }],
        };
        assert.equal((await split(ajeno, badPercentages)).status, 403);
        assert.equal((await split(beto, equal([beto, carla], { paidBy: carla.user.id }))).status, 403);
        assert.deepEqual(await balance(), []);
        assert.deepEqual(await expenses(), []);
        assert.equal((await split(ana, equal([beto, carla], { paidBy: beto.user.id }))).status, 201);
    });
});

void test("R4: un miembro con cuerpo invalido recibe 400 y el administrador global tambien", async () => {
    await withEntities(async (app) => {
        const { beto, split } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        assert.equal((await split(beto, {})).status, 400);
        assert.equal((await split(admin, {})).status, 400);
    });
});

void test("R3: sumas que no cuadran, categoria, no miembros y hogar inexistente responden 422 sin escribir", async () => {
    await withEntities(async (app) => {
        const { ana, beto, ajeno, common, equal, split, balance, expenses } = await household(app);
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const pct = (a: number, b: number) =>
            common({
                splitType: "percentage",
                participants: [
                    { userId: ana.user.id, basisPoints: a },
                    { userId: beto.user.id, basisPoints: b },
                ],
            });
        const exact = (a: number, b: number) =>
            common({
                splitType: "exact",
                participants: [
                    { userId: ana.user.id, amountInCents: a },
                    { userId: beto.user.id, amountInCents: b },
                ],
            });
        const cases: [string, Actor, unknown][] = [
            ["percentage 9999", ana, pct(5000, 4999)],
            ["percentage 10001", ana, pct(5000, 5001)],
            ["exact 99", ana, exact(60, 39)],
            ["exact 101", ana, exact(60, 41)],
            ["categoria inexistente", ana, equal([ana], { categoryId: randomUUID() })],
            ["participante no miembro", ana, equal([ana, ajeno])],
            ["paidBy no miembro", ana, equal([ana], { paidBy: ajeno.user.id })],
            ["hogar inexistente (admin global)", admin, equal([ana], { groupId: randomUUID() })],
        ];
        for (const [name, who, payload] of cases) {
            const reply = await split(who, payload);
            assert.equal(reply.status, 422, name);
            assert.equal(errorCode(reply), "unprocessable_entity", name);
        }
        assert.deepEqual(await balance(), []);
        assert.deepEqual(await expenses(), []);
    });
});

void test("R12: los errores no revelan partes calculadas ni ids ajenos", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, equal, split } = await household(app);
        const reply = await split(ana, equal([ana, ajeno]));
        assert.equal(reply.status, 422);
        const text = JSON.stringify(reply.body);
        assert.ok(!text.includes(ajeno.user.id));
        assert.ok(!/\b50\b/.test(text));
    });
});

void test("R12: otros metodos sobre repartir responden 405 con Allow: POST", async () => {
    await withEntities(async (app) => {
        const { beto } = await household(app);
        for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, SPLIT, beto);
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "POST", method);
        }
    });
});

void test("R13: /gastos/repartir no se confunde con /gastos/:id y el CRUD de gastos sigue igual", async () => {
    await withEntities(async (app) => {
        const { ana, equal, split } = await household(app);
        const created = await split(ana, equal([ana]));
        assert.equal(created.status, 201);
        assert.equal((await app.call("GET", `/api/v1/gastos/${String(created.body.id)}`, ana)).status, 200);
        assert.equal((await app.call("GET", "/api/v1/gastos/repartir", ana)).status, 405);
    });
});

void test("R6: la edicion y el borrado de un gasto repartido ajustan los saldos como los de POST /gastos", async () => {
    await withEntities(async (app) => {
        const { ana, beto, equal, split, balance } = await household(app);
        const created = await split(ana, equal([ana, beto]));
        assert.deepEqual(await balance(), [50]);
        const patched = await app.call("PATCH", `/api/v1/gastos/${String(created.body.id)}`, ana, {
            split: [
                { userId: ana.user.id, amountInCents: 20 },
                { userId: beto.user.id, amountInCents: 80 },
            ],
        });
        assert.equal(patched.status, 200);
        assert.deepEqual(await balance(), [80]);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(created.body.id)}`, ana)).status, 204);
        assert.deepEqual(await balance(), []);
    });
});
