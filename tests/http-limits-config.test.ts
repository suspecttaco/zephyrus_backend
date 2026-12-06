import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadHttpLimits } from "../src/infrastructure/security/http-limits-config.js";

void test("sin variable o vacía el límite de cuerpo es 102400 bytes", () => {
    assert.deepEqual(loadHttpLimits({}), { bodyLimitBytes: 102_400 });
    assert.deepEqual(loadHttpLimits({ HTTP_BODY_LIMIT_BYTES: "" }), { bodyLimitBytes: 102_400 });
});

void test("los extremos y un valor intermedio del rango se aceptan", () => {
    assert.equal(loadHttpLimits({ HTTP_BODY_LIMIT_BYTES: "1024" }).bodyLimitBytes, 1024);
    assert.equal(loadHttpLimits({ HTTP_BODY_LIMIT_BYTES: "1048576" }).bodyLimitBytes, 1_048_576);
    assert.equal(loadHttpLimits({ HTTP_BODY_LIMIT_BYTES: "10485760" }).bodyLimitBytes, 10_485_760);
});

for (const raw of ["abc", "0", "1023", "10485761", "99999999999", "1.5", "-5", "1e5", " 2048"]) {
    void test(`HTTP_BODY_LIMIT_BYTES=${JSON.stringify(raw)} se rechaza con un error de configuración`, () => {
        assert.throws(
            () => loadHttpLimits({ HTTP_BODY_LIMIT_BYTES: raw }),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.match(error.message, /HTTP_BODY_LIMIT_BYTES/);
                assert.match(error.message, /between 1024 and 10485760/);
                return true;
            },
        );
    });
}

void test("el defecto de configuración coincide con el de la app", async () => {
    const { DEFAULT_BODY_LIMIT_BYTES } = await import("../src/presentation/http-hardening.js");
    assert.equal(loadHttpLimits({}).bodyLimitBytes, DEFAULT_BODY_LIMIT_BYTES);
});
