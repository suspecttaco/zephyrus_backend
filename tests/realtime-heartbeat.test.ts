import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadRealtimeConfig } from "../src/infrastructure/realtime/realtime-config.js";
import { startTestApp } from "./helpers.js";
import type { RealtimeTestOptions, TestApp } from "./helpers.js";
import { connect, waitUntil } from "./support/realtime-client.js";
import type { ConnectOptions, TestSocket } from "./support/realtime-client.js";

const open: TestApp[] = [];
const sockets: TestSocket[] = [];

async function start(options: RealtimeTestOptions) {
    const app = await startTestApp(undefined, { realtime: options });
    open.push(app);
    return app as TestApp & Required<Pick<TestApp, "realtime">>;
}

async function join(app: Awaited<ReturnType<typeof start>>, options: ConnectOptions = {}): Promise<TestSocket> {
    const socket = await connect(app.realtime.wsURL, {
        token: await app.realtime.tokenFor(randomUUID()),
        ...options,
    });
    sockets.push(socket);
    return socket;
}

afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.ws.terminate();
    for (const app of open.splice(0)) await app.close();
});

void test("una conexion que no responde pong se termina al siguiente ciclo y el hub queda en cero", async () => {
    const app = await start({ config: { heartbeatIntervalMs: 50 } });
    const mute = await join(app, { autoPong: false });
    assert.equal(app.realtime.hub.size(), 1);

    await mute.waitClosed();
    await waitUntil(() => app.realtime.hub.size() === 0, "hub vacio");

    assert.equal(app.realtime.server.connectionCount(), 0);
    assert.ok(mute.pings >= 1);
});

void test("una conexion que responde pong sigue abierta tras varios ciclos y recibe pings periodicos", async () => {
    const app = await start({ config: { heartbeatIntervalMs: 50 } });
    const responsive = await join(app);
    const mute = await join(app, { autoPong: false });

    await waitUntil(() => responsive.pings >= 5, "cinco pings");
    await mute.waitClosed();

    assert.equal(responsive.ws.readyState, 1);
    assert.equal(app.realtime.hub.size(), 1);
    assert.equal(app.realtime.server.connectionCount(), 1);
});

void test("el intervalo por defecto es de 30 segundos y se anuncia en connection.ready", async () => {
    assert.equal(loadRealtimeConfig({}).heartbeatIntervalMs, 30_000);
    const app = await start({});

    const socket = await join(app);

    assert.equal(socket.frames[0].data.heartbeatIntervalMs, 30_000);
    assert.equal(socket.pings, 0);
});
