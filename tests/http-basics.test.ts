// Middlewares Express y continuidad legacy.
// health exacto, users legacy, CSV semilla, JSON malformado 4xx,
// CORS con origen específico, headers Helmet, gzip negociado,
// 500 sin secretos y arranque de cluster con almacenes aislados.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startTestApp, ExplodingAccountRepository, readJson } from "./helpers.js";

// Puerto libre efímero para no chocar con ejecuciones concurrentes/previas
// (el puerto fijo 3977 causaba fallos intermitentes del test de cluster).
async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (address === null || typeof address === "string") {
                reject(new Error("no se pudo obtener un puerto libre"));
                return;
            }
            const { port } = address;
            server.close(() => {
                resolve(port);
            });
        });
    });
}

// Una conexión nueva por petición (agent:false) para que el round-robin del
// cluster reparta entre workers; con keep-alive las peticiones reutilizan el
// socket y todas caen en el mismo worker.
function getStatusCode(url: string, headers: Record<string, string> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
        const request = http.get(url, { agent: false, headers }, (response) => {
            response.resume();
            response.on("end", () => {
                resolve(response.statusCode ?? 0);
            });
        });
        request.on("error", reject);
    });
}

// Un solo socket persistente: todas las peticiones caen en el mismo worker del cluster.
function sameWorkerClient(port: number): {
    send: (method: string, path: string, body: unknown, token?: string) => Promise<{ status: number; body: unknown }>;
    close: () => void;
} {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    return {
        send: (method, route, body, token) =>
            new Promise((resolve, reject) => {
                const payload = body === undefined ? undefined : JSON.stringify(body);
                const request = http.request(
                    {
                        host: "127.0.0.1",
                        port,
                        path: route,
                        method,
                        agent,
                        headers: {
                            ...(payload ? { "content-type": "application/json" } : {}),
                            ...(token ? { authorization: `Bearer ${token}` } : {}),
                        },
                    },
                    (response) => {
                        const chunks: Buffer[] = [];
                        response.on("data", (chunk: Buffer) => chunks.push(chunk));
                        response.on("end", () => {
                            const text = Buffer.concat(chunks).toString("utf8");
                            resolve({ status: response.statusCode ?? 0, body: text ? JSON.parse(text) : null });
                        });
                    },
                );
                request.on("error", reject);
                request.end(payload);
            }),
        close: () => {
            agent.destroy();
        },
    };
}

let ctx: Awaited<ReturnType<typeof startTestApp>>;

before(async () => {
    ctx = await startTestApp();
});

after(async () => {
    await ctx.close();
});

void test("GET /api/health responde 200 con el cuerpo exacto {status:'ok'}", async () => {
    const response = await fetch(`${ctx.baseURL}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
});

void test("las rutas /api/users fueron retiradas", async () => {
    const response = await fetch(`${ctx.baseURL}/api/users`);
    assert.equal(response.status, 404);
});

void test("GET /api/movements/export sirve el CSV de semilla heredada por stream", async () => {
    const response = await fetch(`${ctx.baseURL}/api/movements/export`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/csv/);
    const body = await response.text();
    // Cabecera CSV de la semilla heredada (no refleja el CRUD nuevo).
    assert.ok(body.length > 0);
    const firstLine = body.split("\n")[0] ?? "";
    assert.ok(firstLine.length > 0);
    // La semilla genera 500 movimientos: el CSV tiene muchas filas.
    assert.ok(body.split("\n").length > 100);
});

void test("JSON malformado responde 4xx sin modificar datos", async () => {
    const response = await ctx.api(`/accounts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid json",
    });
    assert.ok(response.status >= 400 && response.status < 500);

    // No se persistió nada: la lista sigue vacía.
    const list = await ctx.api(`/accounts`);
    assert.deepEqual(await list.json(), []);
});

void test("CORS permite el origen local http://localhost:3000 (específico, no *)", async () => {
    const allowed = await fetch(`${ctx.baseURL}/api/health`, {
        headers: { origin: "http://localhost:3000" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:3000");

    const rejected = await fetch(`${ctx.baseURL}/api/health`, {
        headers: { origin: "http://evil.example.com" },
    });
    assert.equal(rejected.status, 200);
    // Origen no permitido: sin header de autorización CORS.
    assert.equal(rejected.headers.get("access-control-allow-origin"), null);
});

void test("Helmet añade headers de seguridad", async () => {
    const response = await fetch(`${ctx.baseURL}/api/health`);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.ok(response.headers.get("strict-transport-security"));
});

void test("gzip se negocia con Accept-Encoding y body suficiente; sin negociación no comprime", async () => {
    // El CSV de semilla (500 filas) supera el umbral de compresión.
    const compressed = await fetch(`${ctx.baseURL}/api/movements/export`, {
        headers: { "accept-encoding": "gzip" },
    });
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers.get("content-encoding"), "gzip");

    // http.get nativo NO envía accept-encoding: sin negociación, sin gzip.
    const encoding = await new Promise<string | undefined>((resolve, reject) => {
        const request = http.get(`${ctx.baseURL}/api/movements/export`, (res) => {
            resolve(res.headers["content-encoding"]);
            res.resume();
        });
        request.on("error", reject);
    });
    assert.equal(encoding, undefined);
});

void test("500 genérico no expone secretos ni trazas del error", async () => {
    const failing = await startTestApp({
        accountRepository: new ExplodingAccountRepository(),
    });
    try {
        const response = await failing.api(`/accounts/whatever`);
        assert.equal(response.status, 500);
        const body = await readJson(response);
        assert.deepEqual(body, {
            error: { code: "internal_server_error", message: "An unexpected error occurred." },
        });
        const raw = JSON.stringify(body);
        assert.ok(!raw.includes("hunter2"), "la respuesta no expone el secreto inyectado");
        assert.ok(!raw.includes("secret"));
    } finally {
        await failing.close();
    }
});

void test("cluster arranca workers con health y CSV; cada worker con almacén aislado", async () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const port = await getFreePort();
    const child = spawn(process.execPath, ["--import", "tsx", "src/cluster.js"], {
        cwd: root,
        env: { ...process.env, JWT_SECRET: "cluster-jwt-secret-0123456789-abcdefghijk", PORT: String(port) },
        stdio: ["ignore", "pipe", "pipe"],
    });
    try {
        // Espera a que health responda. Puerto efímero + margen amplio:
        // arrancar N workers (cada uno importando tsx) puede tardar bajo
        // carga, lo que antes provocaba fallos intermitentes con el puerto
        // fijo 3977 y solo 5 s de espera.
        let healthy = false;
        for (let i = 0; i < 300 && !healthy; i += 1) {
            try {
                const response = await fetch(`http://127.0.0.1:${String(port)}/api/health`);
                healthy = response.status === 200;
            } catch {
                // worker aún no listo
            }
            if (!healthy) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }
        assert.ok(healthy, "cluster health no respondió");

        const csv = await fetch(`http://127.0.0.1:${String(port)}/api/movements/export`);
        assert.equal(csv.status, 200);
        assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);

        // Usuario y cuenta creados por HTTP: quedan en el worker que atendió el socket.
        const client = sameWorkerClient(port);
        const credentials = { email: "cluster@example.com", password: "Clave1234", name: "Cluster" };
        assert.equal((await client.send("POST", "/api/v1/auth/register", credentials)).status, 201);
        const login = await client.send("POST", "/api/v1/auth/login", {
            email: credentials.email,
            password: credentials.password,
        });
        assert.equal(login.status, 200);
        const token = (login.body as { accessToken: string }).accessToken;
        const created = await client.send("POST", "/api/v1/accounts", { name: "Cluster Probe", type: "DEBIT" }, token);
        client.close();
        assert.equal(created.status, 201);
        const account = created.body as { id: string };

        // Aislamiento: cada worker tiene su propio almacén. Conexiones nuevas
        // (getStatusCode) fuerzan el reparto entre workers; con keep-alive
        // todo iría al mismo. El health responde en cuanto el primer worker
        // escucha y los demás aún están importando tsx, así que se reintenta
        // hasta ver un 401 de un worker ajeno (no conoce al usuario) en lugar de
        // fijar un número de intentos.
        let sawVisible = false;
        let sawNotFound = false;
        const deadline = Date.now() + 20_000;
        const mustSeeNotFound = os.cpus().length > 1;
        while (Date.now() < deadline && !(sawVisible && (sawNotFound || !mustSeeNotFound))) {
            const status = await getStatusCode(`http://127.0.0.1:${String(port)}/api/v1/accounts/${account.id}`, {
                authorization: `Bearer ${token}`,
            });
            if (status === 200) {
                sawVisible = true;
            }
            if (status === 401) {
                sawNotFound = true;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(sawVisible, "la cuenta es visible en su worker");
        if (os.cpus().length > 1) {
            assert.ok(sawNotFound, "con varios workers, al menos uno no ve la cuenta (aislamiento)");
        }
    } finally {
        child.kill("SIGTERM");
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
});
