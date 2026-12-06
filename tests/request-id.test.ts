import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { currentRequestId } from "../src/application/logging/request-scope.js";
import type { Account } from "../src/domain/entities/account.js";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { captureConsole, rawRequest } from "./support/auth-support.js";
import { withEntities } from "./support/entities-support.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { startTestApp } from "./helpers.js";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const JSON_HEADERS = { "content-type": "application/json" };
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));

function loggedLines(output: string, event: string): Record<string, unknown>[] {
    return output
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((entry) => entry.event === event);
}

void test("toda clase de respuesta lleva X-Request-Id con un UUID v4 nuevo", async () => {
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(), {
        maxAttempts: 2,
        maxAttemptsPerIp: 20,
        windowSeconds: 900,
    });
    const app = await startAuthTestApp({ loginThrottle: throttle });
    try {
        const credentials = JSON.stringify({ email: "nadie@example.test", password: "Incorrecta99" });
        const post = (): Promise<Response> =>
            fetch(`${app.baseURL}/api/v1/auth/login`, { method: "POST", headers: JSON_HEADERS, body: credentials });
        const throttled = [await post(), await post(), await post()];
        const responses: [string, Response][] = [
            ["200", await fetch(`${app.baseURL}/api/v1/health`)],
            ["401", await fetch(`${app.baseURL}/api/v1/auth/me`)],
            ["404", await fetch(`${app.baseURL}/api/v1/nada`)],
            ["405", await fetch(`${app.baseURL}/api/v1/auth/login`)],
            [
                "413",
                await fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "POST",
                    headers: JSON_HEADERS,
                    body: JSON.stringify({ pad: "a".repeat(110_000) }),
                }),
            ],
            [
                "400",
                await fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "POST",
                    headers: JSON_HEADERS,
                    body: "{no es json",
                }),
            ],
            ["429", throttled[2]],
            [
                "preflight",
                await fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "OPTIONS",
                    headers: { origin: "http://localhost:3000", "access-control-request-method": "POST" },
                }),
            ],
        ];
        assert.equal(responses[6][1].status, 429);
        assert.equal(responses[7][1].status, 204);
        const ids = new Set<string>();
        for (const [name, response] of responses) {
            const id = response.headers.get("x-request-id") ?? "";
            assert.match(id, UUID_V4, name);
            ids.add(id);
            await response.arrayBuffer();
        }
        assert.equal(ids.size, responses.length);
    } finally {
        await app.close();
    }
});

void test("una descarga de reporte conserva X-Request-Id junto a sus cabeceras", () =>
    withEntities(async (app) => {
        const world = await reportsHttpWorld(app);
        const csv = await world.download("csv", world.ana);
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get("x-request-id") ?? "", UUID_V4);
        const pdf = await world.download("pdf", world.ana);
        assert.equal(pdf.status, 200);
        assert.match(pdf.headers.get("x-request-id") ?? "", UUID_V4);
    }));

void test("un X-Request-Id entrante válido se devuelve igual", async () => {
    const app = await startTestApp();
    try {
        for (const id of ["abcdefgh", "front-end.req_0001", "A".repeat(64)]) {
            const response = await fetch(`${app.baseURL}/api/v1/health`, { headers: { "x-request-id": id } });
            assert.equal(response.headers.get("x-request-id"), id);
            await response.arrayBuffer();
        }
    } finally {
        await app.close();
    }
});

void test("un X-Request-Id inválido o duplicado se reemplaza por un UUID sin eco del valor", async () => {
    const app = await startTestApp();
    try {
        const rejected = [
            "corto",
            "A".repeat(65),
            "con espacios 12345",
            "punto;y;coma;1",
            '"comillas"123',
            "ñandú-12345",
        ];
        for (const id of rejected) {
            const response = await rawRequest(app.baseURL, {
                path: "/api/v1/health",
                headers: { "x-request-id": id },
            });
            const returned = String(response.headers["x-request-id"]);
            assert.match(returned, UUID_V4, id);
            assert.ok(!returned.includes(id), id);
        }
        const duplicated = await rawRequest(app.baseURL, {
            path: "/api/v1/health",
            headers: { "x-request-id": ["valido-uno-1", "valido-dos-2"] },
        });
        assert.match(String(duplicated.headers["x-request-id"]), UUID_V4);
    } finally {
        await app.close();
    }
});

void test("un id con contenido de ataque nunca llega a los logs", async () => {
    const app = await startTestApp();
    const capture = captureConsole();
    try {
        const attack = 'x\n{"event":"access_denied"}';
        await (
            await fetch(`${app.baseURL}/api/v1/health`, { headers: { "x-request-id": encodeURIComponent(attack) } })
        ).text();
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    assert.doesNotMatch(capture.output(), /access_denied|%7B/);
    assert.equal(loggedLines(capture.output(), "http_request").length, 1);
});

void test("cincuenta peticiones concurrentes dejan cada una su línea con su propio id", async () => {
    const app = await startTestApp();
    const capture = captureConsole();
    const ids = Array.from({ length: 50 }, (_unused, index) => `req-concurrente-${String(index).padStart(3, "0")}`);
    try {
        const responses = await Promise.all(
            ids.map((id, index) =>
                fetch(`${app.baseURL}/api/v1/nada-${String(index)}`, { headers: { "x-request-id": id } }),
            ),
        );
        for (const [index, response] of responses.entries()) {
            assert.equal(response.headers.get("x-request-id"), ids[index]);
            await response.arrayBuffer();
        }
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    const lines = loggedLines(capture.output(), "http_request");
    assert.equal(lines.length, 50);
    for (const line of lines) {
        const index = Number(String(line.path).split("nada-")[1]);
        assert.equal(line.requestId, ids[index], String(line.path));
    }
});

class RecordingAccountRepository extends InMemoryAccountRepository {
    readonly seen: (string | undefined)[] = [];

    override save(account: Account): Promise<void> {
        this.seen.push(currentRequestId());
        return super.save(account);
    }
}

void test("un POST con cuerpo conserva el id dentro del caso de uso y en las líneas posteriores", async () => {
    const accounts = new RecordingAccountRepository();
    const app = await startTestApp({ accountRepository: accounts });
    try {
        const id = "post-con-cuerpo-0001";
        const response = await app.api("/accounts", {
            method: "POST",
            headers: { ...JSON_HEADERS, "x-request-id": id },
            body: JSON.stringify({ name: "Débito", type: "DEBIT" }),
        });
        assert.equal(response.status, 201);
        assert.equal(response.headers.get("x-request-id"), id);
        assert.deepEqual(accounts.seen, [id]);
    } finally {
        await app.close();
    }
});

void test("las líneas de seguridad y de error comparten el id de la petición", async () => {
    const app = await startTestApp();
    const capture = captureConsole();
    try {
        const response = await app.api(`/usuarios/${randomUUID()}/rol`, {
            method: "PATCH",
            headers: { ...JSON_HEADERS, "x-request-id": "cuerpo-y-403-0001" },
            body: JSON.stringify({ role: "READER" }),
        });
        await response.arrayBuffer();
        await settle();
    } finally {
        capture.restore();
        await app.close();
    }
    const lines = capture
        .output()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.ok(lines.length >= 1);
    for (const line of lines) assert.equal(line.requestId, "cuerpo-y-403-0001", String(line.event));
});

void test("el preflight CORS expone X-Request-Id a los navegadores y el cuerpo de las respuestas no cambia", async () => {
    const app = await startTestApp();
    try {
        const preflight = await fetch(`${app.baseURL}/api/v1/auth/login`, {
            method: "OPTIONS",
            headers: { origin: "http://localhost:3000", "access-control-request-method": "POST" },
        });
        assert.match(preflight.headers.get("access-control-expose-headers") ?? "", /X-Request-Id/i);
        const simple = await fetch(`${app.baseURL}/api/v1/health`, { headers: { origin: "http://localhost:3000" } });
        assert.match(simple.headers.get("access-control-expose-headers") ?? "", /X-Request-Id/i);
        const missing = await fetch(`${app.baseURL}/api/v1/nada`);
        assert.deepEqual(await missing.json(), {
            error: { code: "unauthorized", message: "Authentication is required or the credentials are invalid." },
        });
    } finally {
        await app.close();
    }
});
