import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { gzipSync } from "node:zlib";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { ExplodingAccountRepository, readJson } from "./helpers.js";

const LIMIT = 102_400;
const EMAIL = "ana@example.com";
const PASSWORD = "Clave1234";
const JSON_HEADERS = { "content-type": "application/json" };
const PAYLOAD_TOO_LARGE = {
    error: { code: "payload_too_large", message: "The request body is too large." },
};

let app: AuthTestApp;
let token: string;

before(async () => {
    app = await startAuthTestApp();
    assert.equal((await app.register({ email: EMAIL, password: PASSWORD, name: "Ana" })).status, 201);
    const login = await app.login({ email: EMAIL, password: PASSWORD });
    token = ((await readJson(login)) as { accessToken: string }).accessToken;
});

after(async () => {
    await app.close();
});

function assertHardenedHeaders(headers: Headers, context: string): void {
    assert.equal(headers.get("x-powered-by"), null, `x-powered-by en ${context}`);
    assert.equal(headers.get("x-content-type-options"), "nosniff", `nosniff en ${context}`);
    assert.equal(headers.get("x-frame-options"), "DENY", `x-frame-options en ${context}`);
    assert.match(headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, `csp en ${context}`);
}

function jsonOfSize(bytes: number): string {
    const overhead = JSON.stringify({ pad: "" }).length;
    return JSON.stringify({ pad: "a".repeat(bytes - overhead) });
}

interface RawResult {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
}

function rawRequest(
    baseURL: string,
    options: { path: string; method?: string; headers?: http.OutgoingHttpHeaders; chunks: Buffer[]; end?: boolean },
): Promise<RawResult> {
    return new Promise((resolve, reject) => {
        const request = http.request(
            `${baseURL}${options.path}`,
            { method: options.method ?? "POST", headers: options.headers, agent: false },
            (response) => {
                const parts: Buffer[] = [];
                response.on("data", (part: Buffer) => parts.push(part));
                response.on("end", () => {
                    resolve({
                        status: response.statusCode ?? 0,
                        headers: response.headers,
                        body: Buffer.concat(parts).toString("utf8"),
                    });
                });
            },
        );
        request.on("error", reject);
        for (const chunk of options.chunks) request.write(chunk);
        if (options.end !== false) request.end();
    });
}

void test("las cabeceras de seguridad acompañan a respuestas de éxito y de error", async () => {
    const cases: { name: string; status: number; request: () => Promise<Response> }[] = [
        { name: "health 200", status: 200, request: () => fetch(`${app.baseURL}/api/v1/health`) },
        {
            name: "register 201",
            status: 201,
            request: () => app.register({ email: "bea@example.com", password: PASSWORD, name: "Bea" }),
        },
        {
            name: "register duplicado 409",
            status: 409,
            request: () => app.register({ email: EMAIL, password: PASSWORD, name: "Ana" }),
        },
        { name: "login 400", status: 400, request: () => app.login({}) },
        { name: "login 401", status: 401, request: () => app.login({ email: EMAIL, password: "Mala12345" }) },
        { name: "ruta protegida 401", status: 401, request: () => fetch(`${app.baseURL}/api/v1/auth/me`) },
        {
            name: "me 200",
            status: 200,
            request: () => app.me(token),
        },
        {
            name: "ruta inexistente 404",
            status: 404,
            request: () => fetch(`${app.baseURL}/api/v1/nada`, { headers: { authorization: `Bearer ${token}` } }),
        },
        {
            name: "método no permitido 405",
            status: 405,
            request: () => fetch(`${app.baseURL}/api/v1/auth/login`, { method: "GET" }),
        },
        {
            name: "preflight CORS",
            status: 204,
            request: () =>
                fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "OPTIONS",
                    headers: {
                        origin: "http://localhost:3000",
                        "access-control-request-method": "POST",
                    },
                }),
        },
        {
            name: "413",
            status: 413,
            request: () =>
                fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "POST",
                    headers: JSON_HEADERS,
                    body: jsonOfSize(LIMIT + 1),
                }),
        },
        {
            name: "415",
            status: 415,
            request: () =>
                fetch(`${app.baseURL}/api/v1/auth/login`, {
                    method: "POST",
                    headers: { ...JSON_HEADERS, "content-encoding": "x-unknown" },
                    body: "x",
                }),
        },
        {
            name: "400 JSON malformado",
            status: 400,
            request: () =>
                fetch(`${app.baseURL}/api/v1/auth/login`, { method: "POST", headers: JSON_HEADERS, body: "{" }),
        },
    ];
    for (const entry of cases) {
        const response = await entry.request();
        assert.equal(response.status, entry.status, entry.name);
        assertHardenedHeaders(response.headers, entry.name);
        await response.arrayBuffer();
    }
});

void test("logout 204 y el 429 de login llevan las mismas cabeceras", async () => {
    const loggedIn = await app.login({ email: EMAIL, password: PASSWORD });
    const fresh = ((await readJson(loggedIn)) as { accessToken: string }).accessToken;
    const logout = await app.logout(fresh);
    assert.equal(logout.status, 204);
    assertHardenedHeaders(logout.headers, "logout");

    const limited = await startAuthTestApp();
    try {
        await limited.register({ email: EMAIL, password: PASSWORD, name: "Ana" });
        for (let i = 0; i < 5; i += 1) await limited.login({ email: EMAIL, password: "Mala12345" });
        const blocked = await limited.login({ email: EMAIL, password: "Mala12345" });
        assert.equal(blocked.status, 429);
        assertHardenedHeaders(blocked.headers, "429");
        assert.ok(blocked.headers.get("retry-after"));
    } finally {
        await limited.close();
    }
});

void test("un error 500 simulado conserva las cabeceras y no pierde la protección", async () => {
    const failing = await startAuthTestApp({ overrides: { accountRepository: new ExplodingAccountRepository() } });
    try {
        const response = await failing.api(`/accounts/whatever`);
        assert.equal(response.status, 500);
        assertHardenedHeaders(response.headers, "500");
    } finally {
        await failing.close();
    }
});

void test("un cuerpo de exactamente el límite no da 413 y uno de un byte más sí", async () => {
    const exact = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: jsonOfSize(LIMIT),
    });
    assert.notEqual(exact.status, 413);
    assert.equal(exact.status, 400);
    const over = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: jsonOfSize(LIMIT + 1),
    });
    assert.equal(over.status, 413);
    assert.deepEqual(await readJson(over), PAYLOAD_TOO_LARGE);
});

void test("bodyLimitBytes inyectado fija el límite de esa app", async () => {
    const small = await startAuthTestApp({ overrides: { bodyLimitBytes: 2048 } });
    try {
        const ok = await fetch(`${small.baseURL}/api/v1/auth/login`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonOfSize(2048),
        });
        assert.equal(ok.status, 400);
        const over = await fetch(`${small.baseURL}/api/v1/auth/login`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonOfSize(2049),
        });
        assert.equal(over.status, 413);
        const stillDefaultElsewhere = await fetch(`${app.baseURL}/api/v1/auth/login`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonOfSize(2049),
        });
        assert.equal(stillDefaultElsewhere.status, 400);
    } finally {
        await small.close();
    }
});

void test("Content-Length declarado mayor al límite da 413 y el cuerpo no se almacena ni se refleja", async () => {
    const body = Buffer.from(jsonOfSize(LIMIT * 3));
    const result = await rawRequest(app.baseURL, {
        path: "/api/v1/auth/login",
        headers: { ...JSON_HEADERS, "content-length": String(body.length) },
        chunks: [body],
    });
    assert.equal(result.status, 413);
    assert.deepEqual(JSON.parse(result.body), PAYLOAD_TOO_LARGE);
    assert.equal(result.headers["x-frame-options"], "DENY");
    assert.equal(result.headers["x-powered-by"], undefined);
});

void test("Transfer-Encoding chunked que supera el límite da 413 y por debajo no", async () => {
    const piece = Buffer.from("a".repeat(10_000));
    const chunks = (count: number): Buffer[] => [
        Buffer.from('{"pad":"'),
        ...Array.from({ length: count }, () => piece),
        Buffer.from('"}'),
    ];
    const over = await rawRequest(app.baseURL, {
        path: "/api/v1/auth/login",
        headers: { ...JSON_HEADERS, "transfer-encoding": "chunked" },
        chunks: chunks(11),
    });
    assert.equal(over.status, 413);
    assert.deepEqual(JSON.parse(over.body), PAYLOAD_TOO_LARGE);
    const under = await rawRequest(app.baseURL, {
        path: "/api/v1/auth/login",
        headers: { ...JSON_HEADERS, "transfer-encoding": "chunked" },
        chunks: chunks(5),
    });
    assert.equal(under.status, 400);
});

void test("un cuerpo gzip pequeño que se infla por encima del límite da 413", async () => {
    const inflated = jsonOfSize(1_048_576);
    const compressed = gzipSync(inflated);
    assert.ok(compressed.length < 2048, `comprimido ${String(compressed.length)}`);
    const response = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: { ...JSON_HEADERS, "content-encoding": "gzip" },
        body: compressed,
    });
    assert.equal(response.status, 413);
    assert.deepEqual(await readJson(response), PAYLOAD_TOO_LARGE);
    assertHardenedHeaders(response.headers, "gzip 413");
});

void test("el 413 es idéntico sin token, con token inválido, con token válido y en rutas inexistentes", async () => {
    const body = jsonOfSize(LIMIT + 1);
    const send = async (path: string, method: string, auth?: string): Promise<[number, unknown, string[]]> => {
        const response = await fetch(`${app.baseURL}${path}`, {
            method,
            headers: { ...JSON_HEADERS, ...(auth ? { authorization: auth } : {}) },
            body,
        });
        const relevant = [
            response.headers.get("content-type") ?? "",
            response.headers.get("x-frame-options") ?? "",
            response.headers.get("x-content-type-options") ?? "",
            response.headers.get("content-security-policy") ?? "",
        ];
        return [response.status, await readJson(response), relevant];
    };
    const reference = await send("/api/v1/auth/login", "POST");
    assert.equal(reference[0], 413);
    const variants: [string, string, string | undefined][] = [
        ["/api/v1/auth/register", "POST", undefined],
        ["/api/v1/auth/logout", "POST", `Bearer ${token}`],
        ["/api/v1/cuentas", "POST", undefined],
        ["/api/v1/cuentas", "POST", "Bearer basura"],
        ["/api/v1/cuentas", "POST", `Bearer ${token}`],
        ["/api/v1/cuentas/00000000-0000-4000-8000-000000000000", "PUT", `Bearer ${token}`],
        ["/api/v1/cuentas/00000000-0000-4000-8000-000000000000", "PATCH", undefined],
        ["/api/v1/no-existe", "POST", undefined],
        ["/api/v1/no-existe", "DELETE", "Bearer basura"],
        ["/api/accounts", "POST", undefined],
        ["/api/no-existe", "POST", undefined],
    ];
    for (const [path, method, auth] of variants) {
        assert.deepEqual(await send(path, method, auth), reference, `${method} ${path}`);
    }
});

void test("400 por JSON malformado y 415 por codificación no soportada no cambian", async () => {
    const malformed = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: '{"email":',
    });
    assert.equal(malformed.status, 400);
    assert.equal((await readJson(malformed)).error instanceof Object, true);
    assert.equal(((await readJson(await app.login({}))).error as { code: string }).code, "invalid_request");
    const unsupported = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: { ...JSON_HEADERS, "content-encoding": "x-unknown" },
        body: "x",
    });
    assert.equal(unsupported.status, 415);
    assert.equal(((await readJson(unsupported)).error as { code: string }).code, "unsupported_media_type");
});

void test("el cuerpo del 413 no contiene nada del contenido enviado", async () => {
    const secret = "SECRETO-UNICO-12345";
    const response = await fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ email: secret, password: secret, pad: "a".repeat(LIMIT) }),
    });
    assert.equal(response.status, 413);
    const raw = await response.text();
    assert.ok(!raw.includes(secret));
    assert.deepEqual(JSON.parse(raw), PAYLOAD_TOO_LARGE);
    assert.equal("details" in (JSON.parse(raw) as { error: object }).error, false);
});
