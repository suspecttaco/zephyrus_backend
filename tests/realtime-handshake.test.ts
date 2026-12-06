import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { createJwtTokenService } from "../src/infrastructure/security/jose-token-service.js";
import { Secret } from "../src/infrastructure/security/jwt-config.js";
import { startTestApp } from "./helpers.js";
import type { RealtimeTestOptions, TestApp } from "./helpers.js";
import { connect, connectExpectingRejection, rawUpgrade, waitUntil } from "./support/realtime-client.js";
import type { TestSocket } from "./support/realtime-client.js";
import { captureConsole, fakeClock, testJwtConfig, tokenIdOf } from "./support/auth-support.js";

const open: TestApp[] = [];
const sockets: TestSocket[] = [];

async function start(options: RealtimeTestOptions = {}): Promise<TestApp & Required<Pick<TestApp, "realtime">>> {
    const app = await startTestApp(undefined, { realtime: options });
    open.push(app);
    return app as TestApp & Required<Pick<TestApp, "realtime">>;
}

async function opened(url: string, options: Parameters<typeof connect>[1]): Promise<TestSocket> {
    const socket = await connect(url, options);
    sockets.push(socket);
    return socket;
}

afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.ws.terminate();
    for (const app of open.splice(0)) await app.close();
});

const unauthorizedBody = {
    error: { code: "unauthorized", message: "Authentication is required or the credentials are invalid." },
};

void test("una peticion HTTP normal a la ruta del canal responde 426 con el envelope de error", async () => {
    const app = await start();
    const response = await fetch(`${app.baseURL}/api/v1/ws`);

    assert.equal(response.status, 426);
    assert.equal(response.headers.get("upgrade"), "websocket");
    assert.deepEqual(await response.json(), {
        error: { code: "invalid_request", message: "The request is invalid." },
    });
});

void test("un Upgrade a una ruta distinta responde 404 y cierra el socket", async () => {
    const app = await start();

    const response = await rawUpgrade(app.baseURL, "/api/v1/otra-ruta");

    assert.equal(response.status, 404);
    assert.deepEqual(JSON.parse(response.body), {
        error: { code: "not_found", message: "The requested resource was not found." },
    });
    assert.equal(response.headers.connection, "close");
});

void test("el token por subprotocolo abre el canal, negocia solo bearer y envia connection.ready", async () => {
    const app = await start({ config: { heartbeatIntervalMs: 12_345 } });
    const userId = randomUUID();
    const token = await app.realtime.tokenFor(userId);

    const socket = await opened(app.realtime.wsURL, { token, via: "subprotocol" });

    assert.equal(socket.ws.protocol, "bearer");
    assert.deepEqual(socket.frames[0], {
        type: "connection.ready",
        data: { userId, heartbeatIntervalMs: 12_345 },
    });
    assert.equal(app.realtime.hub.countFor(userId), 1);
    assert.ok(!socket.raw.join("").includes(token));
});

void test("el token por cabecera Authorization abre el canal", async () => {
    const app = await start();
    const userId = randomUUID();
    const token = await app.realtime.tokenFor(userId);

    const socket = await opened(app.realtime.wsURL, { token, via: "header" });

    assert.equal(socket.frames[0].type, "connection.ready");
    assert.equal(socket.frames[0].data.userId, userId);
});

void test("sin credencial, con credencial mal formada o en la query string responde 401 uniforme", async () => {
    const app = await start();
    const token = await app.realtime.tokenFor(randomUUID());
    const url = app.realtime.wsURL;

    const cases: [string, Promise<{ status: number; body: unknown; protocol: string | undefined }>][] = [
        ["sin token", connectExpectingRejection(url)],
        ["query token", connectExpectingRejection(`${url}?token=${token}`)],
        ["query access_token", connectExpectingRejection(`${url}?access_token=${token}`)],
        ["subprotocolo sin token", connectExpectingRejection(url, { protocols: ["bearer"] })],
        ["subprotocolo con otro nombre", connectExpectingRejection(url, { protocols: ["basic", token] })],
        ["token malformado", connectExpectingRejection(url, { token: "no-es-un-jwt" })],
        ["token malformado por cabecera", connectExpectingRejection(url, { token: "abc", via: "header" })],
    ];
    for (const [label, pending] of cases) {
        const rejection = await pending;
        assert.equal(rejection.status, 401, label);
        assert.deepEqual(rejection.body, unauthorizedBody, label);
        assert.equal(rejection.protocol, undefined, label);
    }
    assert.equal(app.realtime.hub.size(), 0);
});

void test("un token expirado, firmado con otra clave, revocado o de usuario inexistente responde 401 igual", async () => {
    const app = await start();
    const url = app.realtime.wsURL;
    const userId = randomUUID();
    const valid = await app.realtime.tokenFor(userId);

    const past = fakeClock(new Date("2020-01-01T00:00:00.000Z"));
    const expired = (await createJwtTokenService(testJwtConfig(), { now: past.now }).sign(userId)).accessToken;
    const foreign = (
        await createJwtTokenService(
            testJwtConfig({ secret: new Secret("otra-clave-0123456789-abcdefghijklmnopq") }),
        ).sign(userId)
    ).accessToken;
    const ghost = (await createJwtTokenService(testJwtConfig()).sign(randomUUID())).accessToken;

    const logout = await fetch(`${app.baseURL}/api/v1/auth/logout`, {
        method: "POST",
        headers: { authorization: `Bearer ${valid}` },
    });
    assert.equal(logout.status, 204);

    for (const [label, token] of [
        ["expirado", expired],
        ["otra clave", foreign],
        ["revocado", valid],
        ["usuario inexistente", ghost],
    ] as const) {
        for (const via of ["subprotocol", "header"] as const) {
            const rejection = await connectExpectingRejection(url, { token, via });
            assert.equal(rejection.status, 401, `${label} ${via}`);
            assert.deepEqual(rejection.body, unauthorizedBody, `${label} ${via}`);
        }
    }
});

void test("el JWT del handshake no aparece en los logs ni en la respuesta de rechazo", async () => {
    const app = await start();
    const token = await app.realtime.tokenFor(randomUUID());
    const capture = captureConsole();
    try {
        const socket = await opened(app.realtime.wsURL, { token });
        await connectExpectingRejection(`${app.realtime.wsURL}?token=${token}`);
        await fetch(`${app.baseURL}/api/v1/ws?token=${token}`);
        socket.ws.close();
        await socket.waitClosed();
        const secondPart = token.split(".")[1];
        const output = capture.output();
        assert.ok(!output.includes(token));
        assert.ok(!output.includes(secondPart));
        assert.ok(!/sec-websocket-protocol/i.test(output));
        assert.ok(!output.includes(`Bearer ${token}`));
    } finally {
        capture.restore();
    }
});

void test("el usuario que supera el limite de conexiones recibe 429 y otro usuario no se ve afectado", async () => {
    const app = await start({ config: { maxConnectionsPerUser: 2 } });
    const userId = randomUUID();
    const token = await app.realtime.tokenFor(userId);

    await opened(app.realtime.wsURL, { token });
    const second = await opened(app.realtime.wsURL, { token });
    const rejection = await connectExpectingRejection(app.realtime.wsURL, { token });

    assert.equal(rejection.status, 429);
    assert.deepEqual(rejection.body, {
        error: { code: "too_many_requests", message: "Too many login attempts. Try again later." },
    });
    await opened(app.realtime.wsURL, { token: await app.realtime.tokenFor(randomUUID()) });

    second.ws.close();
    await second.waitClosed();
    await opened(app.realtime.wsURL, { token });
    assert.equal(app.realtime.hub.countFor(userId), 2);
});

void test("handshakes simultaneos del mismo usuario no rebasan el limite", async () => {
    const app = await start({ config: { maxConnectionsPerUser: 2 } });
    const userId = randomUUID();
    const token = await app.realtime.tokenFor(userId);

    const attempts = await Promise.allSettled(Array.from({ length: 6 }, () => connect(app.realtime.wsURL, { token })));
    for (const attempt of attempts) if (attempt.status === "fulfilled") sockets.push(attempt.value);

    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 2);
    assert.equal(app.realtime.hub.countFor(userId), 2);
});

void test("con WS_ALLOWED_ORIGINS solo se acepta un Origin de la lista", async () => {
    const app = await start({ config: { allowedOrigins: ["https://app.example.com"] } });
    const token = await app.realtime.tokenFor(randomUUID());

    const wrong = await connectExpectingRejection(app.realtime.wsURL, {
        token,
        headers: { origin: "https://evil.example.com" },
    });
    const missing = await connectExpectingRejection(app.realtime.wsURL, { token });
    await opened(app.realtime.wsURL, { token, headers: { origin: "https://app.example.com" } });

    assert.equal(wrong.status, 403);
    assert.deepEqual(wrong.body, {
        error: { code: "forbidden", message: "You are not allowed to perform this action." },
    });
    assert.equal(missing.status, 403);
});

void test("sin WS_ALLOWED_ORIGINS no se valida el Origin", async () => {
    const app = await start();
    const token = await app.realtime.tokenFor(randomUUID());

    await opened(app.realtime.wsURL, { token, headers: { origin: "https://cualquiera.example.com" } });
    await opened(app.realtime.wsURL, { token });
});

void test("un mensaje del cliente mayor de 1 KiB cierra con 1009 y uno binario con 1003", async () => {
    const app = await start();
    const token = await app.realtime.tokenFor(randomUUID());
    const big = await opened(app.realtime.wsURL, { token });
    big.ws.send("x".repeat(1025));
    assert.equal((await big.waitClosed()).code, 1009);

    const binary = await opened(app.realtime.wsURL, { token });
    binary.ws.send(Buffer.from([1, 2, 3]));
    assert.equal((await binary.waitClosed()).code, 1003);
    await waitUntil(() => app.realtime.hub.size() === 0, "hub vacio");
});

void test("los mensajes de texto validos del cliente se ignoran y el canal sigue abierto", async () => {
    const app = await start();
    const userId = randomUUID();
    const socket = await opened(app.realtime.wsURL, { token: await app.realtime.tokenFor(userId) });

    socket.ws.send(JSON.stringify({ type: "expense.created", data: {} }));
    socket.ws.send("x".repeat(1024));
    await app.realtime.hub.publish(
        { kind: "user", userId },
        {
            id: "m1",
            type: "balance.changed",
            occurredAt: "2026-12-01T00:00:00.000Z",
            groupId: null,
            data: { cause: "x" },
        },
    );
    await socket.waitFor((frames) => frames.some((frame) => frame.id === "m1"), "m1");

    assert.equal(socket.ws.readyState, WebSocket.OPEN);
    assert.deepEqual(socket.types(), ["connection.ready", "balance.changed"]);
});

void test("el id del token no se expone en ningun mensaje del canal", async () => {
    const app = await start();
    const userId = randomUUID();
    const token = await app.realtime.tokenFor(userId);
    const socket = await opened(app.realtime.wsURL, { token });

    assert.ok(!socket.raw.join("").includes(tokenIdOf(token)));
});
