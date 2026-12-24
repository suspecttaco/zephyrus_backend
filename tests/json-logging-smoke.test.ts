import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryAccountRepository } from "../src/infrastructure/memory/in-memory-account-repository.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { captureConsole } from "./support/auth-support.js";
import { LEAKY_MESSAGE, SENTINELS, captureSentinelRun } from "./support/log-sentinels.js";

const OFFENSIVE_SECRETS = [
    "Password123!",
    "wrong_password_",
    "TOKEN_USUARIO_A_SIMULADO",
    "mass_assignment@uas.edu.mx",
    "brute_force_victim@uas.edu.mx",
];

class LeakyAccountRepository extends InMemoryAccountRepository {
    override findById(_id: string): never {
        throw new Error(LEAKY_MESSAGE);
    }
}

const JSON_HEADERS = { "Content-Type": "application/json" };
const FAKE_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.FIRMA_CORRUPTA_MALICIOSA";

async function driveOffensiveTraffic(baseURL: string): Promise<void> {
    const send = (route: string, init: { method: string; headers?: Record<string, string>; body?: string }) =>
        fetch(`${baseURL}${route}`, init).then((reply) => reply.text());
    const post = (route: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
        send(route, { method: "POST", headers, body: JSON.stringify(body) });

    await post("/api/v1/auth/register", {
        email: "mass_assignment@uas.edu.mx",
        password: "Password123!",
        isAdmin: true,
    });
    await post("/api/v1/auth/register", {});
    await post("/api/v1/auth/login", { email: "mass_assignment@uas.edu.mx", password: "Password123!" });
    for (let attempt = 1; attempt <= 6; attempt++) {
        await post("/api/v1/auth/login", {
            email: "brute_force_victim@uas.edu.mx",
            password: `wrong_password_${String(attempt)}`,
        });
    }
    const simulated = { Authorization: "Bearer TOKEN_USUARIO_A_SIMULADO" };
    await send("/api/v1/grupohogares/00000000-0000-0000-0000-000000000000", { method: "GET", headers: simulated });
    await send("/api/v1/usuarios/ffffffff-ffff-ffff-ffff-ffffffffffff", {
        method: "PUT",
        headers: { ...simulated, ...JSON_HEADERS },
        body: JSON.stringify({ accion: "tamper" }),
    });
    await post("/api/v1/grupohogares", { cantidad: "NO_ES_UN_NUMERO_VALIDO" });
    await send("/api/v1/auth/me", { method: "GET", headers: { Authorization: `Bearer ${FAKE_TOKEN}` } });
    await send("/api/v1/auth/login", { method: "POST", headers: JSON_HEADERS, body: "{ no es json" });
    // El servidor puede cortar la conexion al rechazar el cuerpo gigante; el trafico generado es lo que importa.
    await post("/api/v1/auth/login", { blob: "A".repeat(2 * 1024 * 1024) }).catch(() => "");
    await send("/api/v1/ruta-inexistente", { method: "GET" });
    await send("/api/v1/health", { method: "GET" });
}

void test("el trafico ofensivo no deja secretos en las líneas de log y todas son JSON con nivel", async () => {
    const app = await startAuthTestApp({ overrides: { requestLogging: true } });
    const capture = captureConsole();
    let logs: string;
    try {
        await driveOffensiveTraffic(app.baseURL);
        await new Promise((resolve) => setTimeout(resolve, 50));
        logs = capture.output();
    } finally {
        capture.restore();
        await app.close();
    }
    const lines = logs.split("\n").filter((line) => line.length > 0);
    assert.ok(lines.length >= 10, String(lines.length));
    for (const line of lines) {
        const entry = JSON.parse(line) as Record<string, unknown>;
        assert.ok(["debug", "info", "warn", "error"].includes(String(entry.level)), line);
        assert.equal(typeof entry.event, "string", line);
    }
    for (const secret of OFFENSIVE_SECRETS) assert.ok(!logs.includes(secret), secret);
    assert.doesNotMatch(logs, /Bearer |eyJ[A-Za-z0-9_-]+\./);
});

void test("el recorrido con centinelas únicos no escribe ninguno en ninguna salida de consola", async () => {
    const { output, accessToken } = await captureSentinelRun(() =>
        startAuthTestApp({ overrides: { requestLogging: true, accountRepository: new LeakyAccountRepository() } }),
    );
    assert.match(output, /"event":"http_error"/);
    for (const [name, sentinel] of Object.entries(SENTINELS)) assert.ok(!output.includes(sentinel), name);
    assert.ok(!output.includes(accessToken));
});
