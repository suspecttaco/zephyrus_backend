import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const readme = readFileSync(path.join(root, "_old_README.md"), "utf8");
const envExample = readFileSync(path.join(root, ".env.example"), "utf8");

function section(title: string): string {
    const start = readme.indexOf(`### ${title}`);
    assert.notEqual(start, -1, `falta la subseccion ${title}`);
    const end = readme.indexOf("\n## ", start);
    return readme.slice(start, end === -1 ? undefined : end);
}

void test("el README documenta el cierre de sesion, la clave, el TTL, el orden, el fail-open y los limites", () => {
    const text = section("Cierre de sesión y revocación de tokens");
    for (const term of [
        "POST /api/v1/auth/logout",
        "204",
        "idempotente",
        "auth:revoked:<jti>",
        "SET ... NX PX",
        "JWT_CLOCK_TOLERANCE_SECONDS",
        "lista negra",
        "fail-open",
        "token_revocation_unavailable",
        "token_revocation_recovered",
        "respaldo",
        "10 000",
        "refresh tokens",
        "allkeys-",
        "un viaje a Redis",
        "REDIS_COMMAND_TIMEOUT_MS",
    ]) {
        assert.ok(text.toLowerCase().includes(term.toLowerCase()), `la subseccion debe mencionar ${term}`);
    }
});

void test("la tabla de la API de autenticacion lista el logout y .env.example aclara que no hay variables nuevas", () => {
    assert.match(readme, /\| `POST \/api\/v1\/auth\/logout` +\| protegido/);
    assert.match(envExample, /lista negra de tokens revocados/);
});
