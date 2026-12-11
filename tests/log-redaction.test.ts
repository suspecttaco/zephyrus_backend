import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, serializeError } from "../src/application/logging/redact.js";

const MASK = "[REDACTED]";
const asRecord = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

const SENSITIVE_KEYS = [
    "authorization",
    "Authorization",
    "cookie",
    "Set-Cookie",
    "set_cookie",
    "password",
    "passwordHash",
    "password_hash",
    "newPassword",
    "currentPassword",
    "token",
    "accessToken",
    "refresh-token",
    "refreshToken",
    "zx_refresh",
    "previousRefreshToken",
    "idToken",
    "jwt",
    "JWT",
    "secret",
    "jwtSecret",
    "apiKey",
    "API_KEY",
    "privateKey",
    "credentials",
    "clientSecret",
    "csrfToken",
    "dbPassword",
    "signingKey",
];

for (const key of SENSITIVE_KEYS) {
    void test(`la clave ${key} se redacta con independencia de mayúsculas y separadores`, () => {
        assert.deepEqual(redact({ [key]: "valor-secreto-1" }), { [key]: MASK });
    });
}

void test("una clave sensible anidada en objetos y arreglos se redacta en cualquier nivel", () => {
    const result = asRecord(redact({ a: { b: [{ c: { password: "x1y2z3" } }], keep: "visible" } }));
    assert.deepEqual(result, { a: { b: [{ c: { password: MASK } }], keep: "visible" } });
});

void test("la regla por sufijo sobre-redacta a propósito: monkey se oculta y keyboard y tokenizer no", () => {
    assert.deepEqual(redact({ monkey: "banana", keyboard: "qwerty", tokenizer: "bpe", userId: "u1" }), {
        monkey: MASK,
        keyboard: "qwerty",
        tokenizer: "bpe",
        userId: "u1",
    });
});

void test("un valor no cadena bajo clave sensible también se oculta", () => {
    assert.deepEqual(redact({ token: 12345, password: { nested: "x" }, secret: null }), {
        token: MASK,
        password: MASK,
        secret: MASK,
    });
});

const VALUE_CASES: [string, string, string][] = [
    ["Bearer", "falla con Bearer abc.DEF-123_x~+/= en la cabecera", "Bearer abc.DEF-123_x"],
    ["Basic", "Basic dXNlcjpwYXNz recibido", "dXNlcjpwYXNz"],
    ["JWT completo", "token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl fin", "eyJhbGciOiJIUzI1NiJ9"],
    ["JWT sin firma", "eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.", "eyJhbGciOiJub25lIn0"],
    ["URL con credenciales", "connect postgres://admin:s3cr3t-pw@db.local:5432/app", "s3cr3t-pw"],
    ["correo", "contacto ana.perez+x@example.test ahora", "ana.perez+x@example.test"],
];

for (const [name, input, leaked] of VALUE_CASES) {
    void test(`por valor: ${name} se sustituye dentro de una cadena`, () => {
        const result = redact({ message: input }) as { message: string };
        assert.ok(result.message.includes(MASK), result.message);
        assert.ok(!result.message.includes(leaked), result.message);
    });
}

void test("el texto sin patrones sensibles pasa intacto", () => {
    assert.deepEqual(redact({ message: "GET /api/v1/gastos/:id respondió 404" }), {
        message: "GET /api/v1/gastos/:id respondió 404",
    });
});

void test("el recorrido corta en 6 niveles, marca ciclos y no lanza", () => {
    const deep: Record<string, unknown> = {};
    let cursor = deep;
    for (let level = 0; level < 10; level += 1) {
        cursor.next = {};
        cursor = cursor.next as Record<string, unknown>;
    }
    assert.match(JSON.stringify(redact(deep)), /\[Truncated\]/);

    const cyclic: Record<string, unknown> = { name: "a" };
    cyclic.self = cyclic;
    const result = asRecord(redact(cyclic));
    assert.equal(result.name, "a");
    assert.equal(result.self, "[Circular]");
});

void test("Error, BigInt, Date, funciones y símbolos se tratan sin lanzar", () => {
    const result = asRecord(
        redact({
            error: new TypeError("mensaje con ana@example.test"),
            big: 10n,
            when: new Date("2026-12-01T10:00:00.000Z"),
            fn: () => 1,
            sym: Symbol("x"),
        }),
    );
    assert.deepEqual(result.error, { name: "TypeError" });
    assert.equal(result.big, "10");
    assert.equal(result.when, "2026-12-01T10:00:00.000Z");
    assert.ok(!("fn" in result) && !("sym" in result));
});

void test("un getter que lanza se marca como ilegible y el resto de campos se conserva", () => {
    const hostile = {
        ok: "visible",
        get boom(): string {
            throw new Error("no se puede leer");
        },
    };
    assert.deepEqual(redact(hostile), { ok: "visible", boom: "[Unreadable]" });
});

void test("las cadenas se truncan a 500 caracteres con puntos suspensivos", () => {
    const result = redact({ message: "a".repeat(2000) }) as { message: string };
    assert.equal(result.message, `${"a".repeat(500)}...`);
});

void test("una cadena de 1 MB se procesa en tiempo acotado", () => {
    const result = redact({ message: "x@".repeat(500_000) }) as { message: string };
    assert.ok(result.message.length <= 503);
});

void test("la redacción devuelve una copia y deja intacto el objeto del llamador", () => {
    const original = { password: "x1y2z3", nested: { token: "t0k3n", list: ["Bearer abc12345"] } };
    const snapshot = JSON.stringify(original);
    const copy = redact(original);
    assert.notEqual(copy, original);
    assert.equal(JSON.stringify(original), snapshot);
});

void test("serializeError devuelve nombre y mensaje de un Error y solo el nombre genérico de otro valor", () => {
    assert.deepEqual(serializeError(new RangeError("fuera de rango")), {
        name: "RangeError",
        message: "fuera de rango",
    });
    assert.deepEqual(serializeError("texto"), { name: "UnknownError" });
    assert.deepEqual(serializeError(null), { name: "UnknownError" });
});

void test("la cookie zx_refresh dentro de un texto se redacta sin tocar el resto de la cabecera", () => {
    const token = "A".repeat(43);
    const result = String(redact(`GET /x cookie: a=1; zx_refresh=${token}; b=2`));
    assert.ok(!result.includes(token));
    assert.match(result, /a=1; .*; b=2/);
    assert.deepEqual(redact({ note: `zx_refresh=${token}` }), { note: "[REDACTED]" });
});
