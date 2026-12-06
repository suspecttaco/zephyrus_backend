import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startRbacApp } from "./support/rbac-support.js";

// Prettier fija las comillas dobles; el análisis estático se escribe con simples.
const script = readFileSync(join(import.meta.dirname, "..", "scripts", "k6_load_test.js"), "utf8").replaceAll('"', "'");
const rawScript = readFileSync(join(import.meta.dirname, "..", "scripts", "k6_load_test.js"), "utf8");
const defaultFunction = rawScript.slice(
    rawScript.indexOf("export default function"),
    rawScript.indexOf("export function handleSummary"),
);
const defaultEmail = /__ENV\.K6_EMAIL \|\| '([^']+)'/.exec(script)?.[1] ?? "";
const defaultPassword = /__ENV\.K6_PASSWORD \|\| '([^']+)'/.exec(script)?.[1] ?? "";

function setupBody(): string {
    const start = script.indexOf("export function setup()");
    const end = script.indexOf("export default function");
    return script.slice(start, end);
}

void test("R1: el script k6 existe, es un módulo ES con k6/http y check de k6 y sin dependencias npm", () => {
    assert.match(script, /^import http from 'k6\/http';$/m);
    assert.match(script, /^import \{[^}]*\bcheck\b[^}]*\} from 'k6';$/m);
    assert.doesNotMatch(script, /require\(|from 'node:|from "[^.]/);
});

void test("R2: setup() inicia sesión, registra si el login da 401, reintenta una vez y aborta sin token", () => {
    const setup = setupBody();
    assert.match(setup, /login\(\)/);
    assert.match(script, /\/api\/v1\/auth\/login/);
    assert.match(setup, /res\.status === 401/);
    assert.match(setup, /\/api\/v1\/auth\/register/);
    assert.equal(setup.match(/login\(\)/g)?.length, 2);
    assert.match(setup, /res\.json\('accessToken'\)/);
    assert.match(setup, /fail\(/);
    assert.match(setup, /return \{ token, groupId, userId, categoryId \}/);
    assert.match(script, /__ENV\.K6_EMAIL/);
    assert.match(script, /__ENV\.K6_PASSWORD/);
    assert.match(script, /__ENV\.TARGET_URL/);
    assert.equal(defaultPassword, "K6load2026");
});

void test("R3: Bearer en cada petición privada, status 200 exacto y umbrales del plan", () => {
    assert.match(script, /Authorization: `Bearer \$\{token\}`/);
    assert.doesNotMatch(script, /\[200, 401\]/);
    assert.doesNotMatch(script, /\.includes\(\s*r\.status\s*\)/);
    assert.doesNotMatch(script, /\[\s*200\s*,/);
    assert.match(script, /http_req_duration: \['p\(95\)<200'\]/);
    assert.match(script, /http_req_failed: \['rate<0\.01'\]/);
    const statusChecks = script.match(/r\.status === \d+/g) ?? [];
    assert.ok(statusChecks.length >= 6);
    assert.ok(statusChecks.every((check) => check === "r.status === 200" || check === "r.status === 201"));
    assert.deepEqual(
        statusChecks.filter((check) => check === "r.status === 201"),
        ["r.status === 201"],
    );
    const privateCalls = script.match(/http\.get\([^)]*\{ headers \}\)/g) ?? [];
    assert.equal(privateCalls.length, 7);
});

void test("R2 y R3: la secuencia de setup y de cada iteración funciona contra la app real", async () => {
    const app = await startRbacApp();
    const call = (method: string, path: string, init: { token?: string; body?: unknown } = {}) =>
        fetch(`${app.baseURL}${path}`, {
            method,
            headers: {
                ...(init.body === undefined ? {} : { "content-type": "application/json" }),
                ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
            },
            body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
    try {
        const credentials = { email: defaultEmail, password: defaultPassword };
        assert.equal((await call("POST", "/api/v1/auth/login", { body: credentials })).status, 401);
        const registered = await call("POST", "/api/v1/auth/register", {
            body: { ...credentials, name: "k6 load" },
        });
        assert.equal(registered.status, 201);
        const login = await call("POST", "/api/v1/auth/login", { body: credentials });
        assert.equal(login.status, 200);
        const token = ((await login.json()) as { accessToken: string }).accessToken;
        assert.ok(token.length > 20);

        const groups = (await (await call("GET", "/api/v1/grupohogares?page=1&limit=1", { token })).json()) as {
            data: unknown[];
        };
        assert.equal(groups.data.length, 0);
        const created = await call("POST", "/api/v1/grupohogares", { token, body: { name: "k6 load" } });
        assert.equal(created.status, 201);
        const groupId = ((await created.json()) as { id: string }).id;

        const literal = [...script.matchAll(/\$\{BASE_URL\}(\/api\/v1\/[^`]+)`/g)].map((match) =>
            match[1].replace("${data.groupId}", groupId),
        );
        assert.deepEqual(literal.map((path) => path.split("?")[0]).sort(), [
            "/api/v1/auth/me",
            "/api/v1/auth/me",
            "/api/v1/categoriagastos",
            "/api/v1/categoriagastos",
            "/api/v1/gastos",
            "/api/v1/grupohogares",
            "/api/v1/grupohogares",
            "/api/v1/health",
        ]);
        const privatePaths = literal.filter((path) => !path.startsWith("/api/v1/health"));
        assert.equal(privatePaths.length, 7);
        for (const path of privatePaths) {
            const authorized = await call("GET", path, { token });
            assert.equal(authorized.status, 200, path);
            const anonymous = await call("GET", path);
            assert.equal(anonymous.status, 401, path);
        }
        const meBody = (await (await call("GET", "/api/v1/auth/me", { token })).json()) as { id: string };
        const categories = (await (await call("GET", "/api/v1/categoriagastos?page=1&limit=1", { token })).json()) as {
            data: { id: string }[];
        };
        const written = await call("POST", "/api/v1/gastos", {
            token,
            body: {
                groupId,
                categoryId: categories.data[0]?.id,
                description: "k6 carga",
                amountInCents: 1000,
                split: [{ userId: meBody.id, amountInCents: 1000 }],
            },
        });
        assert.equal(written.status, 201);
        assert.equal((await call("POST", "/api/v1/gastos", { body: {} })).status, 401);

        const health = await call("GET", "/api/v1/health");
        assert.equal(health.status, 200);

        const page = (await (
            await call("GET", `/api/v1/gastos?grupo=${groupId}&page=1&limit=20`, { token })
        ).json()) as { data: unknown[]; total: number };
        assert.deepEqual([Array.isArray(page.data), typeof page.total], [true, "number"]);
        const me = (await (await call("GET", "/api/v1/auth/me", { token })).json()) as { email: string };
        assert.equal(me.email, defaultEmail);

        assert.equal((await call("POST", "/api/v1/auth/login", { body: credentials })).status, 200);
        const wrong = await call("POST", "/api/v1/auth/register", { body: { ...credentials, name: "k6 load" } });
        assert.equal(wrong.status, 409);
    } finally {
        await app.close();
    }
});

void test("R1: el escenario sostenido sube a 100 VUs, mantiene la meseta y baja a 0", () => {
    assert.match(rawScript, /executor: "ramping-vus"/);
    assert.match(rawScript, /\{ duration: "30s", target: 100 \}/);
    assert.match(rawScript, /\{ duration: SUSTAINED_DURATION, target: 100 \}/);
    assert.match(rawScript, /\{ duration: "15s", target: 0 \}/);
    assert.match(rawScript, /__ENV\.K6_SUSTAINED_DURATION \|\| "3m"/);
});

void test("R1: ninguna etapa del escenario sostenido supera 100 VUs", () => {
    const block = rawScript.slice(rawScript.indexOf("scenarios.sustained"), rawScript.indexOf("if (RUN_SPIKE)"));
    const targets = [...block.matchAll(/target: (\d+)/g)].map((match) => Number(match[1]));
    assert.ok(targets.length >= 3);
    assert.ok(Math.max(...targets) <= 100, `etapas: ${targets.join(",")}`);
});

void test("R2: los umbrales oficiales están declarados sin relajar", () => {
    assert.match(rawScript, /http_req_duration: \["p\(95\)<200"\]/);
    assert.match(rawScript, /http_req_failed: \["rate<0\.01"\]/);
});

void test("R3: la iteración escribe un gasto con check 201 exacto", () => {
    assert.match(defaultFunction, /__ITER % 5 === 0/);
    assert.match(defaultFunction, /postJson\("\/api\/v1\/gastos"/);
    assert.match(defaultFunction, /"Crear gasto responde 201": \(r\) => r\.status === 201/);
    assert.doesNotMatch(defaultFunction, /status >= 4|status < 500|status !== 4/);
});

void test("R4: las iteraciones no llaman a login ni a registro y se cuentan 429 y 401", () => {
    assert.doesNotMatch(defaultFunction, /login|register/);
    assert.match(rawScript, /status === 429\) status429\.add/);
    assert.match(rawScript, /status === 401\) status401\.add/);
    assert.match(rawScript, /login devolvio 429/);
});

void test("R10: el script no imprime credenciales ni token", () => {
    assert.doesNotMatch(rawScript, /console\.(log|info|warn|error)/);
    for (const [, message] of rawScript.matchAll(/fail\(`([^`]*)`\)/g)) {
        assert.doesNotMatch(message, /\$\{(PASSWORD|EMAIL|token)\}/);
    }
    assert.match(rawScript, /__ENV\.TARGET_URL \|\| "http:\/\/localhost:3000"/);
    assert.match(rawScript, /__ENV\.K6_EMAIL \|\| /);
    assert.match(rawScript, /__ENV\.K6_PASSWORD \|\| /);
});

void test("R5: handleSummary escribe JSON y Markdown bajo perf/reports/k6", () => {
    assert.match(rawScript, /perf\/reports\/k6\/\$\{REPORT_LABEL\}\.json/);
    assert.match(rawScript, /perf\/reports\/k6\/\$\{REPORT_LABEL\}\.md/);
});

void test("R5: el resumen pide p(99), que k6 no calcula por defecto", () => {
    assert.match(rawScript, /summaryTrendStats: \["avg", "med", "p\(90\)", "p\(95\)", "p\(99\)", "max"\]/);
});
