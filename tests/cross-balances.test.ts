import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./support/entities-support.js";

interface Entry {
    debtorId: string;
    creditorId: string;
    amountInCents: number;
}

async function household(app: EntitiesApp) {
    const [ana, beto, carla] = [await app.actor(), await app.actor(), await app.actor()];
    const lector = await app.actor();
    const ajeno = await app.actor();
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [lector.user, GroupRole.READER],
    ]);
    const categoryId = await app.firstCategoryId();
    const balancePath = `/api/v1/grupos/${group.id}/balance`;
    const balance = async (who: Actor = ana): Promise<Entry[]> => {
        const reply = await app.call("GET", balancePath, who);
        assert.equal(reply.status, 200);
        return reply.body.data as Entry[];
    };
    const expense = (who: Actor, amountInCents: number, split: [Actor, number][]): Promise<Reply> =>
        app.call("POST", "/api/v1/gastos", who, {
            groupId: group.id,
            categoryId,
            description: "Compra",
            amountInCents,
            split: split.map(([actor, cents]) => ({ userId: actor.user.id, amountInCents: cents })),
        });
    return { ana, beto, carla, lector, ajeno, group, balancePath, balance, expense };
}

const owed = (debtor: Actor, creditor: Actor, amountInCents: number): Entry => ({
    debtorId: debtor.user.id,
    creditorId: creditor.user.id,
    amountInCents,
});

void test("R3: un gasto de 300 pagado por Ana repartido 100/100/100 deja a Beto y Cris debiendo 100 a Ana", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, balance, expense } = await household(app);
        assert.equal(
            (
                await expense(ana, 300, [
                    [ana, 100],
                    [beto, 100],
                    [carla, 100],
                ])
            ).status,
            201,
        );
        const entries = await balance();
        assert.equal(entries.length, 2);
        assert.deepEqual(entries.map((entry) => entry.debtorId).sort(), [beto.user.id, carla.user.id].sort());
        for (const entry of entries) {
            assert.equal(entry.creditorId, ana.user.id);
            assert.equal(entry.amountInCents, 100);
        }
    });
});

void test("R3: un gasto con reparto solo del pagador deja el saldo sin cambios", async () => {
    await withEntities(async (app) => {
        const { ana, balance, expense } = await household(app);
        assert.equal((await expense(ana, 500, [[ana, 500]])).status, 201);
        assert.deepEqual(await balance(), []);
    });
});

void test("R3: un gasto rechazado (reparto que no suma) no toca el saldo", async () => {
    await withEntities(async (app) => {
        const { ana, beto, balance, expense } = await household(app);
        assert.equal(
            (
                await expense(ana, 300, [
                    [ana, 100],
                    [beto, 100],
                ])
            ).status,
            422,
        );
        assert.deepEqual(await balance(), []);
    });
});

void test("R4: editar el reparto de 100/100/100 a 150/150 (Cris sale) deja el saldo del nuevo reparto", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, balance, expense } = await household(app);
        const created = await expense(ana, 300, [
            [ana, 100],
            [beto, 100],
            [carla, 100],
        ]);
        const patch = await app.call("PATCH", `/api/v1/gastos/${String(created.body.id)}`, ana, {
            split: [
                { userId: ana.user.id, amountInCents: 150 },
                { userId: beto.user.id, amountInCents: 150 },
            ],
        });
        assert.equal(patch.status, 200);
        assert.deepEqual(await balance(), [owed(beto, ana, 150)]);
    });
});

void test("R4: editar solo la descripcion no cambia los saldos", async () => {
    await withEntities(async (app) => {
        const { ana, beto, balance, expense } = await household(app);
        const created = await expense(ana, 300, [
            [ana, 100],
            [beto, 200],
        ]);
        const patch = await app.call("PATCH", `/api/v1/gastos/${String(created.body.id)}`, ana, {
            description: "Otra",
        });
        assert.equal(patch.status, 200);
        assert.deepEqual(await balance(), [owed(beto, ana, 200)]);
    });
});

void test("R4: editar con reparto cambiando el pagador no es posible y el saldo del gasto previo se conserva", async () => {
    await withEntities(async (app) => {
        const { ana, beto, balance, expense } = await household(app);
        const created = await expense(ana, 300, [
            [ana, 100],
            [beto, 200],
        ]);
        const patch = await app.call("PATCH", `/api/v1/gastos/${String(created.body.id)}`, ana, {
            amountInCents: 400,
        });
        assert.equal(patch.status, 422);
        assert.deepEqual(await balance(), [owed(beto, ana, 200)]);
    });
});

void test("R4: borrar el gasto devuelve los pares a 0 y un DELETE repetido (404) no vuelve a revertir", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, balance, expense } = await household(app);
        const first = await expense(ana, 300, [
            [ana, 100],
            [beto, 100],
            [carla, 100],
        ]);
        const second = await expense(ana, 200, [
            [ana, 100],
            [beto, 100],
        ]);
        assert.deepEqual((await balance()).map((entry) => entry.amountInCents).sort(), [100, 200]);

        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(first.body.id)}`, ana)).status, 204);
        assert.deepEqual(await balance(), [owed(beto, ana, 100)]);
        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(first.body.id)}`, ana)).status, 404);
        assert.deepEqual(await balance(), [owed(beto, ana, 100)]);

        assert.equal((await app.call("DELETE", `/api/v1/gastos/${String(second.body.id)}`, ana)).status, 204);
        assert.deepEqual(await balance(), []);
    });
});

void test("R5: alta, edicion y baja de una participacion suelta mantienen el saldo coherente", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, balance, expense } = await household(app);
        const created = await expense(ana, 1000, [
            [ana, 600],
            [beto, 400],
        ]);
        const expenseId = String(created.body.id);
        const shares = created.body.participations as { id: string; userId: string }[];
        const shareOf = (actor: Actor): string =>
            `/api/v1/participaciongastos/${shares.find((share) => share.userId === actor.user.id)?.id ?? ""}`;
        assert.deepEqual(await balance(), [owed(beto, ana, 400)]);

        assert.equal((await app.call("DELETE", shareOf(beto), ana)).status, 204);
        assert.deepEqual(await balance(), []);

        const add = await app.call("POST", "/api/v1/participaciongastos", ana, {
            expenseId,
            userId: beto.user.id,
            amountInCents: 300,
        });
        assert.equal(add.status, 201);
        const addedPath = `/api/v1/participaciongastos/${String(add.body.id)}`;
        assert.deepEqual(await balance(), [owed(beto, ana, 300)]);

        assert.equal((await app.call("PATCH", addedPath, ana, { amountInCents: 400 })).status, 200);
        assert.deepEqual(await balance(), [owed(beto, ana, 400)]);

        assert.equal((await app.call("PATCH", shareOf(ana), ana, { amountInCents: 500 })).status, 200);
        const extra = await app.call("POST", "/api/v1/participaciongastos", ana, {
            expenseId,
            userId: carla.user.id,
            amountInCents: 100,
        });
        assert.equal(extra.status, 201);
        assert.deepEqual(
            (await balance()).map((entry) => [entry.debtorId, entry.amountInCents]).sort(),
            [
                [beto.user.id, 400],
                [carla.user.id, 100],
            ].sort(),
        );

        assert.equal((await app.call("PATCH", addedPath, ana, { amountInCents: 700 })).status, 409);
        assert.equal((await app.call("DELETE", addedPath, ana)).status, 204);
        assert.deepEqual(await balance(), [owed(carla, ana, 100)]);
        assert.equal((await app.call("DELETE", addedPath, ana)).status, 404);
        assert.deepEqual(await balance(), [owed(carla, ana, 100)]);
    });
});

void test("R5: la participacion del propio pagador no genera deuda al editarla ni al borrarla", async () => {
    await withEntities(async (app) => {
        const { ana, balance, expense } = await household(app);
        const created = await expense(ana, 1000, [[ana, 1000]]);
        const shareId = (created.body.participations as { id: string }[])[0].id;
        const path = `/api/v1/participaciongastos/${shareId}`;
        assert.equal((await app.call("PATCH", path, ana, { amountInCents: 900 })).status, 200);
        assert.deepEqual(await balance(), []);
        assert.equal((await app.call("DELETE", path, ana)).status, 204);
        assert.deepEqual(await balance(), []);
    });
});

void test("R7: la direccion es correcta con el pagador en cualquier orden de UUID", async () => {
    await withEntities(async (app) => {
        const { ana, beto } = await household(app);
        const [low, high] = [ana, beto].sort((left, right) => (left.user.id < right.user.id ? -1 : 1));
        const other = await app.seedGroup(low.user, [[high.user, GroupRole.MEMBER]]);
        const categoryId = await app.firstCategoryId();
        const spend = (payer: Actor, debtor: Actor, amountInCents: number) =>
            app.call("POST", "/api/v1/gastos", payer, {
                groupId: other.id,
                categoryId,
                description: "x",
                amountInCents,
                split: [{ userId: debtor.user.id, amountInCents }],
            });
        const read = async (): Promise<Entry[]> =>
            (await app.call("GET", `/api/v1/grupos/${other.id}/balance`, low)).body.data as Entry[];

        assert.equal((await spend(low, high, 100)).status, 201);
        assert.deepEqual(await read(), [owed(high, low, 100)]);
        assert.equal((await spend(high, low, 350)).status, 201);
        assert.deepEqual(await read(), [owed(low, high, 250)]);
        assert.equal((await spend(low, high, 250)).status, 201);
        assert.deepEqual(await read(), []);
    });
});

void test("R7: forma exacta, omision de pares en 0, orden por monto descendente y desempate, y Cache-Control", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, lector, balancePath, expense } = await household(app);
        assert.equal((await expense(ana, 1000, [[beto, 1000]])).status, 201);
        assert.equal((await expense(ana, 500, [[carla, 500]])).status, 201);
        assert.equal((await expense(beto, 700, [[carla, 700]])).status, 201);
        const settled = await expense(carla, 90, [[lector, 90]]);
        await app.call("DELETE", `/api/v1/gastos/${String(settled.body.id)}`, carla);

        const reply = await app.call("GET", balancePath, ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(Object.keys(reply.body), ["data"]);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        const data = reply.body.data as Entry[];
        assert.deepEqual(data, [owed(beto, ana, 1000), owed(carla, beto, 700), owed(carla, ana, 500)]);
        for (const entry of data)
            assert.deepEqual(Object.keys(entry).sort(), ["amountInCents", "creditorId", "debtorId"]);
    });
});

void test("R7: empates de monto se ordenan por debtorId y luego creditorId", async () => {
    await withEntities(async (app) => {
        const { ana, beto, carla, balancePath, expense } = await household(app);
        assert.equal((await expense(ana, 100, [[beto, 100]])).status, 201);
        assert.equal((await expense(ana, 100, [[carla, 100]])).status, 201);
        const data = (await app.call("GET", balancePath, ana)).body.data as Entry[];
        const expected = [owed(beto, ana, 100), owed(carla, ana, 100)].sort((left, right) =>
            left.debtorId < right.debtorId ? -1 : 1,
        );
        assert.deepEqual(data, expected);
    });
});

void test("R7: un grupo sin saldos devuelve data vacio", async () => {
    await withEntities(async (app) => {
        const { ana, balancePath } = await household(app);
        const reply = await app.call("GET", balancePath, ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, { data: [] });
    });
});

void test("R8: 401 sin token o con token invalido", async () => {
    await withEntities(async (app) => {
        const { balancePath } = await household(app);
        assert.equal((await app.call("GET", balancePath)).status, 401);
        const bad = await app.call("GET", balancePath, { ...(await app.actor()), token: "no.es.un.token" });
        assert.equal(bad.status, 401);
    });
});

void test("R8: 200 a cualquier rol del grupo; 403 al administrador del sistema ajeno", async () => {
    await withEntities(async (app) => {
        const { ana, beto, lector, balancePath } = await household(app);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        for (const who of [ana, beto, lector]) {
            assert.equal((await app.call("GET", balancePath, who)).status, 200);
        }
        assert.equal((await app.call("GET", balancePath, admin)).status, 403);
    });
});

void test("R8: 403 a quien no pertenece, exista o no el grupo, y con id mal formado", async () => {
    await withEntities(async (app) => {
        const { ajeno, balancePath } = await household(app);
        for (const path of [balancePath, `/api/v1/grupos/${randomUUID()}/balance`, "/api/v1/grupos/no-uuid/balance"]) {
            const reply = await app.call("GET", path, ajeno);
            assert.equal(reply.status, 403, path);
            assert.equal(errorCode(reply), "forbidden");
        }
    });
});

void test("R8: 404 de grupo eliminado solo a miembros; 403 al administrador del sistema ajeno", async () => {
    await withEntities(async (app) => {
        const { ana, ajeno, group, balancePath } = await household(app);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        assert.equal((await app.call("GET", `/api/v1/grupos/${randomUUID()}/balance`, admin)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/grupos/no-uuid/balance", admin)).status, 403);

        const alone = await app.seedGroup(ana.user);
        assert.equal((await app.call("DELETE", `/api/v1/grupohogares/${alone.id}`, ana)).status, 204);
        const gone = `/api/v1/grupos/${alone.id}/balance`;
        assert.equal((await app.call("GET", gone, ana)).status, 404);
        assert.equal((await app.call("GET", gone, admin)).status, 403);
        assert.equal((await app.call("GET", gone, ajeno)).status, 403);
        assert.equal((await app.call("GET", balancePath, ana)).status, 200);
        assert.ok(group.id);
    });
});

void test("R8: los demas metodos responden 405 con Allow GET, HEAD", async () => {
    await withEntities(async (app) => {
        const { ana, balancePath } = await household(app);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, balancePath, ana, method === "DELETE" ? undefined : {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
        }
    });
});
