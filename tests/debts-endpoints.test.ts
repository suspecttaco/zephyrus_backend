import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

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
    const path = (suffix: string, id = group.id) => `/api/v1/grupos/${id}/${suffix}`;
    const repartir = (who: Actor, body: Body) =>
        app.call("POST", "/api/v1/gastos/repartir", who, {
            groupId: group.id,
            categoryId,
            description: "Gasto",
            ...body,
        });
    const equal = (who: Actor, amountInCents: number, users: Actor[], extra: Body = {}) =>
        repartir(who, {
            amountInCents,
            splitType: "equal",
            participants: users.map((u) => ({ userId: u.user.id })),
            ...extra,
        });
    const nets = async (who: Actor = ana): Promise<[string, number][]> => {
        const reply = await app.call("GET", path("balances"), who);
        assert.equal(reply.status, 200);
        return rows(reply.body).map((entry) => [entry.userId as string, entry.netInCents as number]);
    };
    const netsOf = async (who: Actor = ana) => Object.fromEntries(await nets(who));
    const plan = async (who: Actor = ana) => {
        const reply = await app.call("GET", path("deudas"), who);
        assert.equal(reply.status, 200);
        return rows(reply.body);
    };
    const pairDebts = async () => rows((await app.call("GET", path("balance"), ana)).body);
    return { ana, beto, carla, lector, ajeno, group, categoryId, path, repartir, equal, nets, netsOf, plan, pairDebts };
}

function netsFromPairs(debts: Body[], members: string[]): Record<string, number> {
    const result: Record<string, number> = Object.fromEntries(members.map((id) => [id, 0]));
    for (const debt of debts) {
        const cents = debt.amountInCents as number;
        result[debt.debtorId as string] = (result[debt.debtorId as string] ?? 0) - cents;
        result[debt.creditorId as string] = (result[debt.creditorId as string] ?? 0) + cents;
    }
    return result;
}

void test("R7: un hogar sin gastos lista a todos los miembros en 0 con orden por userId", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, nets, plan, path } = await household(app);
        const entries = await nets();
        assert.deepEqual(
            entries.map(([id]) => id),
            [ana, beto, carla, lector].map((a) => a.user.id).sort(),
        );
        assert.ok(entries.every(([, net]) => net === 0));
        assert.deepEqual(await plan(), []);
        const reply = await app.call("GET", path("balances"), ana);
        assert.deepEqual(Object.keys(rows(reply.body)[0]).sort(), ["netInCents", "userId"]);
        assert.deepEqual(Object.keys(reply.body), ["data"]);
    });
});

void test("R7/R9: tras repartos de varios tipos los netos suman 0, se ordenan y el plan los salda", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, equal, repartir, nets, plan, netsOf } = await household(app);
        assert.equal((await equal(ana, 100, [ana, beto, carla])).status, 201);
        assert.equal(
            (
                await repartir(beto, {
                    amountInCents: 200,
                    splitType: "shares",
                    participants: [
                        { userId: ana.user.id, shares: 3 },
                        { userId: carla.user.id, shares: 1 },
                    ],
                })
            ).status,
            201,
        );
        assert.equal(
            (
                await repartir(carla, {
                    amountInCents: 90,
                    splitType: "percentage",
                    participants: [
                        { userId: ana.user.id, basisPoints: 2500 },
                        { userId: beto.user.id, basisPoints: 7500 },
                    ],
                })
            ).status,
            201,
        );
        const entries = await nets();
        assert.equal(
            entries.reduce((acc, [, net]) => acc + net, 0),
            0,
        );
        const values = entries.map(([, net]) => net);
        assert.deepEqual(
            values,
            [...values].sort((a, b) => b - a),
        );
        const owed = await netsOf();
        for (const payment of await plan()) {
            owed[payment.debtorId as string] += payment.amountInCents as number;
            owed[payment.creditorId as string] -= payment.amountInCents as number;
        }
        assert.ok(Object.values(owed).every((net) => net === 0));
    });
});

void test("R9: forma, orden de salida y a lo sumo n - 1 pagos en un caso concreto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, equal, plan } = await household(app);
        await equal(ana, 300, [beto, carla]);
        const payments = await plan();
        assert.deepEqual(payments.map((p) => Object.keys(p).sort()).flat(), [
            "amountInCents",
            "creditorId",
            "debtorId",
            "amountInCents",
            "creditorId",
            "debtorId",
        ]);
        assert.deepEqual(
            payments.map((p) => [p.debtorId, p.creditorId, p.amountInCents]).sort(),
            [
                [beto.user.id, ana.user.id, 150],
                [carla.user.id, ana.user.id, 150],
            ].sort(),
        );
        assert.ok(payments.length <= 2);
    });
});

void test("R8: balances es coherente con /balance despues de saldar, editar y borrar", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, equal, netsOf, pairDebts } = await household(app);
        const members = [ana, beto].map((a) => a.user.id);
        const check = async () => {
            assert.deepEqual(await netsOf(), netsFromPairs(await pairDebts(), Object.keys(await netsOf())));
        };
        const created = await equal(ana, 100, [ana, beto]);
        await check();
        assert.equal((await netsOf())[ana.user.id], 50);
        const settle = await app.call("POST", "/api/v1/liquidaciones/saldar", beto, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents: 20,
        });
        assert.equal(settle.status, 201);
        await check();
        assert.equal((await netsOf())[beto.user.id], -30);
        const patched = await app.call("PATCH", `/api/v1/gastos/${String(created.body.id)}`, ana, {
            split: [
                { userId: ana.user.id, amountInCents: 40 },
                { userId: beto.user.id, amountInCents: 60 },
            ],
        });
        assert.equal(patched.status, 200);
        await check();
        assert.equal((await netsOf())[beto.user.id], -40);
        const current = await app.call("GET", `/api/v1/gastos/${String(created.body.id)}`, ana);
        const shareId = String(
            (current.body.participations as Body[]).find((share) => share.userId === beto.user.id)?.id,
        );
        assert.equal(
            (await app.call("PATCH", `/api/v1/participaciongastos/${shareId}`, ana, { amountInCents: 55 })).status,
            200,
        );
        await check();
        assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${shareId}`, ana)).status, 204);
        await check();
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(created.body.id)}`, ana)).status, 204);
        await check();
        const final = await netsOf();
        assert.deepEqual(
            members.map((id) => final[id]),
            [-20, 20],
        );
    });
});

function mulberry32(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

void test("R8: secuencia aleatoria de semilla fija mantiene balances igual a /balance y suma 0", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, group, repartir, netsOf, pairDebts, plan } = await household(app);
        const people = [ana, beto, carla];
        const random = mulberry32(20261115);
        const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)];
        const created: string[] = [];
        for (let step = 0; step < 60; step++) {
            const roll = random();
            if (roll < 0.55 || created.length === 0) {
                const payer = pick(people);
                const chosen = people.filter(() => random() < 0.7);
                const users = chosen.length > 0 ? chosen : [pick(people)];
                const type = pick(["equal", "shares", "percentage"]);
                const participants = users.map((u, index) => {
                    if (type === "equal") return { userId: u.user.id };
                    if (type === "shares") return { userId: u.user.id, shares: 1 + Math.floor(random() * 5) };
                    const base = Math.floor(10_000 / users.length);
                    return {
                        userId: u.user.id,
                        basisPoints: index === users.length - 1 ? 10_000 - base * (users.length - 1) : base,
                    };
                });
                const reply = await repartir(payer, {
                    amountInCents: 1 + Math.floor(random() * 50_000),
                    splitType: type,
                    participants,
                });
                assert.equal(reply.status, 201);
                created.push(String(reply.body.id));
            } else if (roll < 0.8) {
                const from = pick(people);
                const to = pick(people.filter((p) => p !== from));
                const reply = await app.call("POST", "/api/v1/liquidaciones/saldar", from, {
                    groupId: group.id,
                    fromUserId: from.user.id,
                    toUserId: to.user.id,
                    amountInCents: 1 + Math.floor(random() * 5000),
                });
                assert.ok([201, 409].includes(reply.status), String(reply.status));
            } else {
                const id = created.splice(Math.floor(random() * created.length), 1)[0];
                assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, ana)).status, 204);
            }
            const current = await netsOf();
            assert.deepEqual(current, netsFromPairs(await pairDebts(), Object.keys(current)), `paso ${String(step)}`);
            assert.equal(
                Object.values(current).reduce((acc, net) => acc + net, 0),
                0,
            );
            const after = { ...current };
            for (const payment of await plan()) {
                after[payment.debtorId as string] += payment.amountInCents as number;
                after[payment.creditorId as string] -= payment.amountInCents as number;
            }
            assert.ok(Object.values(after).every((net) => net === 0));
        }
    });
});

void test("R10: los tres roles del hogar y un lector global miembro leen (200); el administrador del sistema ajeno no", async () => {
    await withEntities(async (app) => {
        const { ana, beto, lector, nets, plan, group, path } = await household(app);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const globalReader = await app.actor(UserRole.READER);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: group.id, userId: globalReader.user.id, role: GroupRole.READER }),
        );
        for (const who of [ana, beto, lector, globalReader]) {
            assert.ok((await nets(who)).length >= 4);
            assert.deepEqual(await plan(who), []);
        }
        assert.equal((await app.call("GET", path("deudas"), admin)).status, 403);
    });
});

void test("R10: sin token 401, no miembro 403 (exista o no el hogar), también al administrador del sistema", async () => {
    await withEntities(async (app) => {
        const { ajeno, path } = await household(app);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        for (const suffix of ["balances", "deudas"]) {
            assert.equal((await app.call("GET", path(suffix), undefined)).status, 401, suffix);
            assert.equal((await app.call("GET", path(suffix), ajeno)).status, 403, suffix);
            assert.equal((await app.call("GET", path(suffix, randomUUID()), ajeno)).status, 403, suffix);
            assert.equal((await app.call("GET", path(suffix, "no-es-uuid"), ajeno)).status, 403, suffix);
            const missing = await app.call("GET", path(suffix, randomUUID()), admin);
            assert.equal(missing.status, 403, suffix);
            assert.equal(errorCode(missing), "forbidden", suffix);
            assert.equal((await app.call("GET", path(suffix, "no-es-uuid"), admin)).status, 403, suffix);
        }
    });
});

void test("R10: un miembro de un hogar eliminado recibe 404", async () => {
    await withEntities(async (app) => {
        const { ana, group, path } = await household(app);
        assert.equal((await app.call("DELETE", `/api/v1/grupohogares/${group.id}`, ana)).status, 204);
        for (const suffix of ["balances", "deudas"]) {
            assert.equal((await app.call("GET", path(suffix), ana)).status, 404, suffix);
        }
    });
});

void test("R10/R12: otros metodos responden 405 con Allow: GET, HEAD", async () => {
    await withEntities(async (app) => {
        const { beto, path } = await household(app);
        for (const suffix of ["balances", "deudas"]) {
            for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
                const reply = await app.call(method, path(suffix), beto);
                assert.equal(reply.status, 405, `${method} ${suffix}`);
                assert.equal(reply.headers.get("allow"), "GET, HEAD", `${method} ${suffix}`);
            }
        }
    });
});

void test("R7/R9: las lecturas llevan no-store y no pasan por la cache", async () => {
    await withEntities(async (app) => {
        const { ana, path } = await household(app);
        for (const suffix of ["balances", "deudas"]) {
            const reply = await app.call("GET", path(suffix), ana);
            assert.equal(reply.headers.get("cache-control"), "no-store", suffix);
            assert.equal(reply.headers.get("x-cache"), null, suffix);
        }
    });
});

void test("R7: un usuario con saldos que dejo de ser miembro sigue en balances y la suma es 0", async () => {
    await withEntities(async (app) => {
        const { ana, beto, group, equal, nets } = await household(app);
        await equal(ana, 100, [ana, beto]);
        await app.repos.groupMembershipRepository.remove(group.id, beto.user.id);
        const entries = await nets();
        assert.ok(entries.some(([id, net]) => id === beto.user.id && net === -50));
        assert.equal(
            entries.reduce((acc, [, net]) => acc + net, 0),
            0,
        );
    });
});
