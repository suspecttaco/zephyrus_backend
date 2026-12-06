import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEVELOPMENT_JWT_SECRET } from "../src/infrastructure/security/jwt-config.js";
import { spawnTs } from "./support/process-helpers.js";

const root = join(import.meta.dirname, "..");
const SECRET = "SECRETSENTINEL";
const JWT_SECRET = "bootstrap-jwt-secret-0123456789-abcdefghijk";

interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
}

function startServer(env: Record<string, string | undefined>) {
    const merged: Record<string, string | undefined> = { PATH: process.env.PATH ?? "", JWT_SECRET, ...env };
    const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        cwd: root,
        env: Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined)),
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
    });
    const exited = new Promise<RunResult>((resolve) => {
        child.on("exit", (code) => {
            resolve({ code, stdout, stderr });
        });
    });
    const waitForOutput = async (needle: string): Promise<void> => {
        const deadline = Date.now() + 15_000;
        while (!stdout.includes(needle)) {
            if (Date.now() > deadline || child.exitCode !== null) {
                throw new Error(`server did not print "${needle}"\n${stdout}\n${stderr}`);
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
    };
    return { child, exited, waitForOutput };
}

async function runToExit(env: Record<string, string | undefined>): Promise<RunResult> {
    const { exited } = startServer(env);
    return exited;
}

void test("PERSISTENCE_DRIVER desconocido aborta con código 1 nombrando la variable", async () => {
    const result = await runToExit({ PERSISTENCE_DRIVER: "oracle", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PERSISTENCE_DRIVER/);
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("postgres sin DATABASE_URL aborta con código 1 y sin escuchar", async () => {
    const result = await runToExit({ PERSISTENCE_DRIVER: "postgres", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /DATABASE_URL/);
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("postgres inalcanzable aborta con código 1, sin escuchar y sin filtrar la contraseña", async () => {
    const result = await runToExit({
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: `postgres://u:${SECRET}@127.0.0.1:1/x`,
        DATABASE_CONNECT_TIMEOUT_MS: "1000",
        PORT: "0",
    });
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.stdout, /server_started/);
    assert.ok(!result.stdout.includes(SECRET));
    assert.ok(!result.stderr.includes(SECRET));
    assert.match(result.stderr, /"event":"server_startup_failed"/);
});

void test("en memoria arranca y SIGTERM termina con código 0", async () => {
    const { child, exited, waitForOutput } = startServer({ PORT: "0" });
    await waitForOutput("server_started");
    child.kill("SIGTERM");
    const result = await exited;
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"event":"server_closed"/);
});

void test("un segundo SIGTERM durante el apagado no provoca un segundo cierre", async () => {
    const { child, exited, waitForOutput } = startServer({ PORT: "0" });
    await waitForOutput("server_started");
    child.kill("SIGTERM");
    child.kill("SIGINT");
    const result = await exited;
    assert.equal(result.code, 0);
    assert.equal(result.stdout.match(/"event":"server_stopping"/g)?.length, 1);
});

void test("con NODE_ENV=production sin JWT_SECRET sale con 1, nombra la variable y no escucha", async () => {
    const result = await runToExit({ JWT_SECRET: undefined, NODE_ENV: "production", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /"event":"server_startup_failed","error":"JWT_SECRET is required"/);
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("con NODE_ENV=production el error de JWT_SECRET precede al de la base de datos", async () => {
    const result = await runToExit({
        JWT_SECRET: undefined,
        NODE_ENV: "production",
        PERSISTENCE_DRIVER: "postgres",
        DATABASE_URL: "no es una url",
        PORT: "0",
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /JWT_SECRET is required/);
    assert.doesNotMatch(result.stderr, /DATABASE_URL/);
});

void test("con NODE_ENV=production un secreto corto sale con 1 y no aparece en stdout ni stderr", async () => {
    const result = await runToExit({ JWT_SECRET: SECRET, NODE_ENV: "production", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /JWT_SECRET must be at least 32 bytes long/);
    assert.ok(!result.stdout.includes(SECRET));
    assert.ok(!result.stderr.includes(SECRET));
});

void test("con NODE_ENV=production el secreto del ejemplo sale con 1", async () => {
    const example = /^JWT_SECRET=(.*)$/m.exec(readFileSync(join(root, ".env.example"), "utf8"))?.[1] ?? "";
    const result = await runToExit({ JWT_SECRET: example, NODE_ENV: "production", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /JWT_SECRET must not be the development example/);
    assert.ok(!result.stderr.includes(example));
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("con un secreto válido arranca y termina limpiamente", async () => {
    const { child, exited, waitForOutput } = startServer({ PORT: "0" });
    await waitForOutput("server_started");
    child.kill("SIGTERM");
    const result = await exited;
    assert.equal(result.code, 0);
    assert.ok(!result.stdout.includes(JWT_SECRET));
    assert.ok(!result.stderr.includes(JWT_SECRET));
    assert.doesNotMatch(result.stderr, /"event":"server_warning"/);
});

void test("sin JWT_SECRET ni NODE_ENV arranca, advierte una vez y no imprime el secreto", async () => {
    const { child, exited, waitForOutput } = startServer({ JWT_SECRET: undefined, PORT: "0" });
    await waitForOutput("server_started");
    child.kill("SIGTERM");
    const result = await exited;
    assert.equal(result.code, 0);
    assert.equal(result.stderr.match(/"event":"server_warning","reason":"jwt_dev_secret"/g)?.length, 1);
    assert.ok(!result.stdout.includes(DEVELOPMENT_JWT_SECRET));
    assert.ok(!result.stderr.includes(DEVELOPMENT_JWT_SECRET));
});

void test("con un secreto corto y sin NODE_ENV=production arranca, avisa una vez y no imprime el valor", async () => {
    const { child, exited, waitForOutput } = startServer({ JWT_SECRET: SECRET, PORT: "0" });
    await waitForOutput("server_started");
    child.kill("SIGTERM");
    const result = await exited;
    assert.equal(result.code, 0);
    assert.equal(result.stderr.match(/"event":"server_warning","reason":"jwt_weak_secret"/g)?.length, 1);
    assert.ok(!result.stdout.includes(SECRET));
    assert.ok(!result.stderr.includes(SECRET));
});

void test("una variable de hashing inválida aborta con código 1 nombrándola y sin escuchar", async () => {
    const result = await runToExit({ PASSWORD_HASH_COST: "abc", PORT: "0" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PASSWORD_HASH_COST/);
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("un PORT inválido aborta con código 1 nombrando PORT y sin escuchar", async () => {
    const result = await runToExit({ PORT: "abc" });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /PORT/);
    assert.doesNotMatch(result.stdout, /server_started/);
});

void test("el servidor en memoria atiende register, login, me, 401 y 400 y se apaga limpio", async () => {
    const password = "Clave-Centinela-1234";
    const { child, exited, waitForOutput } = spawnTs("src/server.ts", [], {
        PORT: "0",
        PERSISTENCE_DRIVER: "memory",
        JWT_SECRET,
    });
    const [, port] = await waitForOutput(/"event":"server_started".*"port":(\d+)/);
    const base = `http://127.0.0.1:${port}`;
    const post = (path: string, body: unknown): Promise<Response> =>
        fetch(`${base}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });
    try {
        const registered = await post("/api/v1/auth/register", { email: "ana@example.com", password, name: "Ana" });
        assert.equal(registered.status, 201);
        const login = await post("/api/v1/auth/login", { email: "ana@example.com", password });
        assert.equal(login.status, 200);
        const { accessToken } = (await login.json()) as { accessToken: string };
        const me = await fetch(`${base}/api/v1/auth/me`, { headers: { authorization: `Bearer ${accessToken}` } });
        assert.equal(me.status, 200);
        assert.equal((await fetch(`${base}/api/v1/auth/me`)).status, 401);
        assert.equal((await post("/api/v1/auth/register", { email: "ana@example.com" })).status, 400);
    } finally {
        child.kill("SIGTERM");
    }
    const result = await exited;
    assert.equal(result.code, 0);
    for (const text of [result.stdout, result.stderr]) {
        assert.ok(!text.includes(password));
        assert.ok(!text.includes(JWT_SECRET));
    }
});

void test("R16: una variable de la proyeccion invalida aborta con codigo 1 nombrandola, sin escuchar y sin abrir la base", async () => {
    for (const [name, value] of [
        ["PROJECTION_BATCH_SIZE", "0"],
        ["PROJECTION_CATCHUP_INTERVAL_MS", "5"],
    ] as const) {
        const result = await runToExit({
            PERSISTENCE_DRIVER: "postgres",
            DATABASE_URL: `postgres://u:${SECRET}@127.0.0.1:1/x`,
            PORT: "0",
            [name]: value,
        });
        assert.equal(result.code, 1, name);
        assert.match(result.stderr, new RegExp(name), name);
        assert.doesNotMatch(result.stdout, /server_started/);
        assert.doesNotMatch(result.stderr, /"event":"server_startup_failed".*database/i, name);
    }
});

void test("R16: el servidor real arranca la proyeccion tras listen, sirve el resumen y la detiene en el apagado", async () => {
    const password = "Clave-Centinela-1234";
    const { child, exited, waitForOutput } = spawnTs("src/server.ts", [], {
        PORT: "0",
        PERSISTENCE_DRIVER: "memory",
        JWT_SECRET,
        PROJECTION_CATCHUP_INTERVAL_MS: "1000",
    });
    const [, port] = await waitForOutput(/"event":"server_started".*"port":(\d+)/);
    const base = `http://127.0.0.1:${port}`;
    const call = async (method: string, path: string, token?: string, body?: unknown) => {
        const response = await fetch(`${base}${path}`, {
            method,
            headers: {
                ...(token ? { authorization: `Bearer ${token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
    };
    try {
        await call("POST", "/api/v1/auth/register", undefined, { email: "ana@example.com", password, name: "Ana" });
        const login = await call("POST", "/api/v1/auth/login", undefined, { email: "ana@example.com", password });
        const token = String(login.body.accessToken);
        const group = await call("POST", "/api/v1/grupohogares", token, { name: "Casa" });
        assert.equal(group.status, 201, JSON.stringify(group.body));
        const groupId = String(group.body.id);
        const categories = await call("GET", "/api/v1/categoriagastos", token);
        const categoryId = (categories.body.data as { id: string }[])[0].id;
        const me = await call("GET", "/api/v1/auth/me", token);
        const userId = ((me.body.data ?? me.body) as { id: string }).id;
        const expense = await call("POST", "/api/v1/gastos", token, {
            groupId,
            categoryId,
            description: "Compra",
            amountInCents: 1234,
            split: [{ userId, amountInCents: 1234 }],
        });
        assert.equal(expense.status, 201, JSON.stringify(expense.body));
        let stale = true;
        let total = 0;
        for (let attempt = 0; attempt < 100 && stale; attempt += 1) {
            const summary = await call("GET", `/api/v1/grupos/${groupId}/resumen`, token);
            assert.equal(summary.status, 200);
            const data = summary.body.data as { expenses: { totalInCents: number }; consistency: { stale: boolean } };
            total = data.expenses.totalInCents;
            stale = data.consistency.stale;
            if (stale) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(stale, false);
        assert.equal(total, 1234);
        assert.equal((await call("GET", `/api/v1/grupos/${groupId}/resumen`)).status, 401);
    } finally {
        child.kill("SIGTERM");
    }
    const result = await exited;
    assert.equal(result.code, 0);
    assert.match(result.stdout, /"event":"server_closed"/);
    assert.doesNotMatch(result.stderr, /projection/);
});
