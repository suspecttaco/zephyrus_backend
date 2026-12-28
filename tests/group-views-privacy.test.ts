import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupRole } from "../src/domain/enums.js";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";
import { installmentHttpWorld } from "./support/installment-http.js";
import { withRealtimeWorld } from "./support/realtime-world.js";

const MARKER = (name: string, who: string): string => `Privado-${who}-${name}-zx9`;
const AMOUNTS = [7_654_321, 8_765_432, 9_876_543] as const;

async function post(app: EntitiesApp, path: string, who: Actor, body: unknown): Promise<Body> {
    const reply = await app.call("POST", path, who, body);
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body;
}

// Cada miembro tiene cuenta, movimiento y compra a plazos con cadenas y montos distintivos.
async function householdOfThree(app: EntitiesApp) {
    const world = await installmentHttpWorld(app);
    const carla = await app.actor();
    const members = [world.ana, world.beto, carla];
    const names = ["ana", "beto", "carla"];
    for (const [index, who] of members.entries()) {
        const name = names[index];
        const account = await post(app, "/api/v1/cuentas", who, { name: MARKER("cuenta", name), type: "DEBIT" });
        await post(app, `/api/v1/cuentas/${String(account.id)}/movimientos`, who, {
            type: "INCOME",
            amountInCents: AMOUNTS[index],
            description: MARKER("movimiento", name),
        });
        const card = await world.card(who);
        await world.purchase(card.id, { description: MARKER("compra", name), totalAmountInCents: 6_000 }, who);
    }
    const group = await app.seedGroup(world.ana.user, [
        [world.beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
    ]);
    const categoryId = await app.firstCategoryId();
    await post(app, "/api/v1/gastos", world.ana, {
        groupId: group.id,
        categoryId,
        description: "Despensa compartida",
        amountInCents: 3_000,
        split: members.map((who) => ({ userId: who.user.id, amountInCents: 1_000 })),
    });
    return { world, members, group, admin: world.admin };
}

const NAMES = ["ana", "beto", "carla"] as const;
const markersOf = (name: string, index: number): RegExp =>
    new RegExp(
        [...["cuenta", "movimiento", "compra"].map((kind) => MARKER(kind, name)), String(AMOUNTS[index])].join("|"),
    );
const EVERYONE = new RegExp(NAMES.map((name, index) => markersOf(name, index).source).join("|"));
// Decision humana (2 dic): R5 prohibe datos de OTROS miembros; la seccion `personal` de estos dos reportes
// muestra solo las cuentas del propio solicitante.
const OWN_PERSONAL_SECTION = /\/reportes\/(balance|mensual)\?/;

function viewPaths(groupId: string): string[] {
    return [
        `/api/v1/grupos/${groupId}/balance`,
        `/api/v1/grupos/${groupId}/balances`,
        `/api/v1/grupos/${groupId}/deudas`,
        `/api/v1/grupos/${groupId}/resumen`,
        `/api/v1/grupos/${groupId}/libreta?limit=100`,
        `/api/v1/reportes/balance?grupo=${groupId}`,
        `/api/v1/reportes/distribucion-gastos?grupo=${groupId}`,
        `/api/v1/reportes/gasto-vs-presupuesto?grupo=${groupId}`,
        `/api/v1/reportes/analitica?grupo=${groupId}`,
        `/api/v1/reportes/mensual?grupo=${groupId}`,
        `/api/v1/gastos?grupo=${groupId}&limit=100`,
        `/api/v1/liquidaciones?grupo=${groupId}&limit=100`,
        `/api/v1/eventos?grupo=${groupId}&limit=100`,
    ];
}

void test("R5: ninguna vista de hogar contiene datos de otros miembros; el administrador del sistema ajeno recibe 403", async () => {
    const app = await startEntitiesApp();
    try {
        const { members, group, admin } = await householdOfThree(app);
        for (const [index, who] of members.entries()) {
            const others = new RegExp(
                NAMES.flatMap((name, other) => (other === index ? [] : [markersOf(name, other).source])).join("|"),
            );
            for (const path of viewPaths(group.id)) {
                const reply = await app.call("GET", path, who);
                assert.equal(reply.status, 200, path);
                const text = JSON.stringify(reply.body);
                assert.doesNotMatch(text, others, `${path} ${NAMES[index]}`);
                if (!OWN_PERSONAL_SECTION.test(path)) assert.doesNotMatch(text, EVERYONE, path);
            }
        }
        for (const path of viewPaths(group.id)) {
            const reply = await app.call("GET", path, admin);
            assert.equal(reply.status, 403, path);
            assert.doesNotMatch(JSON.stringify(reply.body), EVERYONE, `${path} admin`);
        }
    } finally {
        await app.close();
    }
});

void test("R5: en reportes/balance y reportes/mensual cada solicitante ve solo sus cuentas en personal", async () => {
    const app = await startEntitiesApp();
    try {
        const { members, group } = await householdOfThree(app);
        for (const [index, who] of members.entries()) {
            for (const path of viewPaths(group.id).filter((candidate) => OWN_PERSONAL_SECTION.test(candidate))) {
                const reply = await app.call("GET", path, who);
                assert.match(JSON.stringify(reply.body), markersOf(NAMES[index], index), path);
            }
        }
    } finally {
        await app.close();
    }
});

void test("R5: los datos distintivos si aparecen en las vistas personales de su dueno (la prueba no es vacia)", async () => {
    const app = await startEntitiesApp();
    try {
        const { world } = await householdOfThree(app);
        const own = await app.call("GET", "/api/v1/cuentas", world.ana);
        assert.match(JSON.stringify(own.body), markersOf("ana", 0));
    } finally {
        await app.close();
    }
});

void test("R5: los mensajes de tiempo real del hogar no llevan datos personales de otro miembro", async () => {
    await withRealtimeWorld(async (world) => {
        const anaSocket = await world.listen(world.ana);
        const betoSocket = await world.listen(world.beto);
        const secret = MARKER("cuenta", "beto");
        const account = await world.call(world.beto, "POST", "/cuentas", { name: secret, type: "DEBIT" });
        assert.equal(account.status, 201);
        const { id } = (await account.json()) as { id: string };
        const movement = await world.call(world.beto, "POST", `/cuentas/${id}/movimientos`, {
            type: "INCOME",
            amountInCents: AMOUNTS[1],
            description: MARKER("movimiento", "beto"),
        });
        assert.equal(movement.status, 201);
        const expense = await world.call(world.beto, "POST", "/gastos", {
            groupId: world.groupId,
            categoryId: world.categoryId,
            description: "Gasto del hogar",
            amountInCents: 400,
            split: [{ userId: world.beto.id, amountInCents: 400 }],
        });
        assert.equal(expense.status, 201);
        await world.quiet();
        assert.match(anaSocket.raw.join("\n"), /Gasto del hogar|expense/);
        assert.doesNotMatch(
            anaSocket.raw.join("\n"),
            new RegExp(`${secret}|${MARKER("movimiento", "beto")}|${String(AMOUNTS[1])}`),
        );
        assert.ok(betoSocket.raw.length > 0);
    });
});
