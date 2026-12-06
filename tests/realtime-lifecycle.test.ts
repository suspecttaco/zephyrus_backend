import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startTestApp } from "./helpers.js";
import type { TestApp } from "./helpers.js";
import { connect, rawUpgrade, waitUntil } from "./support/realtime-client.js";
import type { TestSocket } from "./support/realtime-client.js";
import { captureConsole } from "./support/auth-support.js";
import { realtimeWorld, withRealtimeWorld } from "./support/realtime-world.js";

const open: TestApp[] = [];
const sockets: TestSocket[] = [];

afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.ws.terminate();
    for (const app of open.splice(0)) await app.close();
});

function expiryOf(token: string): number {
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp: number };
    return claims.exp * 1000;
}

const expense = (world: { groupId: string; categoryId: string; ana: { id: string } }) => ({
    groupId: world.groupId,
    categoryId: world.categoryId,
    description: "Super",
    amountInCents: 1000,
    split: [{ userId: world.ana.id, amountInCents: 1000 }],
});

void test("el token que expira con el canal abierto cierra la conexion con 4401", async () => {
    let clock = 0;
    const app = await startTestApp(undefined, { realtime: { now: () => clock } });
    open.push(app);
    const token = await app.realtime?.tokenFor(randomUUID());
    assert.ok(app.realtime && token);
    clock = expiryOf(token) - 80;

    const socket = await connect(app.realtime.wsURL, { token });
    sockets.push(socket);

    assert.deepEqual((await socket.waitClosed()).code, 4401);
    await waitUntil(() => app.realtime?.hub.size() === 0, "hub vacio");
});

void test("el logout posterior a la conexion cierra con 4401 solo las conexiones de ese token", async () => {
    await withRealtimeWorld(async (world) => {
        const revoked = await world.listen(world.ana);
        const bystander = await world.listen(world.beto);

        const response = await world.call(world.ana, "POST", "/auth/logout");

        assert.equal(response.status, 204);
        assert.equal((await revoked.waitClosed()).code, 4401);
        assert.equal(bystander.ws.readyState, 1);
    });
});

void test("close cierra todas las conexiones con 1001, vacia el hub y limpia los temporizadores de larga duracion", async () => {
    const created = new Set<unknown>();
    const cleared = new Set<unknown>();
    const original = {
        setInterval: globalThis.setInterval,
        setTimeout: globalThis.setTimeout,
        clearInterval: globalThis.clearInterval,
        clearTimeout: globalThis.clearTimeout,
    };
    const track = (real: (...parameters: never[]) => unknown) =>
        ((handler: () => void, delay?: number, ...args: unknown[]) => {
            const handle = (real as (...parameters: unknown[]) => unknown)(handler, delay, ...args);
            if ((delay ?? 0) >= 60_000) created.add(handle);
            return handle;
        }) as never;
    const untrack = (real: (...parameters: never[]) => unknown) =>
        ((handle: unknown) => {
            cleared.add(handle);
            (real as (handle: unknown) => void)(handle);
        }) as never;
    globalThis.setInterval = track(original.setInterval);
    globalThis.setTimeout = track(original.setTimeout);
    globalThis.clearInterval = untrack(original.clearInterval);
    globalThis.clearTimeout = untrack(original.clearTimeout);
    const world = await realtimeWorld({ config: { heartbeatIntervalMs: 60_000 } });
    try {
        const [one, two] = [await world.listen(world.ana), await world.listen(world.beto)];
        assert.ok(created.size >= 3, "heartbeat y un vencimiento por conexion");

        await world.app.realtime.server.close();

        assert.equal((await one.waitClosed()).code, 1001);
        assert.equal((await two.waitClosed()).code, 1001);
        assert.equal(world.app.realtime.hub.size(), 0);
        assert.equal(world.app.realtime.server.connectionCount(), 0);
        assert.deepEqual(
            [...created].filter((handle) => !cleared.has(handle)),
            [],
        );
    } finally {
        Object.assign(globalThis, original);
        await world.dispose();
    }
});

void test("con el canal deshabilitado el Upgrade recibe 404 y el resto de la API responde igual", async () => {
    const app = await startTestApp(undefined, { realtime: { enabled: false } });
    open.push(app);

    const upgrade = await rawUpgrade(app.baseURL, "/api/v1/ws");
    const health = await fetch(`${app.baseURL}/api/v1/health`);

    assert.equal(upgrade.status, 404);
    assert.equal(health.status, 200);
    assert.equal(app.realtime, undefined);
});

void test("un manejador de entrega que lanza no altera la respuesta HTTP ni deja de registrar el gasto", async () => {
    const capture = captureConsole();
    try {
        await withRealtimeWorld(
            async (world) => {
                const ana = await world.listen(world.ana);

                const response = await world.call(world.ana, "POST", "/gastos", expense(world));

                assert.equal(response.status, 201);
                const body = (await response.json()) as { id: string };
                assert.equal((await world.call(world.ana, "GET", `/gastos/${body.id}`)).status, 200);
                assert.deepEqual(ana.types(), ["connection.ready"]);
                assert.match(capture.output(), /"event":"domain_event_handler_failed"/);
            },
            {
                forwarder: () => ({
                    handle: () => {
                        throw new Error("entrega rota");
                    },
                }),
            },
        );
    } finally {
        capture.restore();
    }
});

void test("la respuesta del gasto es identica con y sin canal en tiempo real", async () => {
    const outcome = async (realtime: false | object) => {
        const world = await realtimeWorld(realtime);
        try {
            const response = await world.call(world.ana, "POST", "/gastos", expense(world));
            const headers = [...response.headers.keys()].filter((name) => name !== "x-request-id" && name !== "etag");
            return {
                status: response.status,
                keys: Object.keys((await response.json()) as object).sort(),
                headers: headers.sort(),
            };
        } finally {
            await world.dispose();
        }
    };

    assert.deepEqual(await outcome({}), await outcome(false));
});
