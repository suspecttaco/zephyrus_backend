import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadServerConfig } from "../src/infrastructure/server-config.js";

void test("PORT ausente, vacío o en blanco usa 3000", () => {
    for (const value of [undefined, "", "  "]) {
        assert.deepEqual(loadServerConfig({ PORT: value }), { port: 3000 });
    }
    assert.deepEqual(loadServerConfig({}), { port: 3000 });
});

void test("enteros decimales de 0 a 65535 se aceptan", () => {
    assert.equal(loadServerConfig({ PORT: "0" }).port, 0);
    assert.equal(loadServerConfig({ PORT: "3000" }).port, 3000);
    assert.equal(loadServerConfig({ PORT: "65535" }).port, 65535);
});

void test("valores inválidos lanzan ConfigError que nombra PORT sin repetir el valor", () => {
    for (const value of ["abc", "-1", "65536", "70000", "3000.5", "3000abc", "0x10", "1e3"]) {
        assert.throws(
            () => loadServerConfig({ PORT: value }),
            (error: unknown) =>
                error instanceof ConfigError && error.message.includes("PORT") && !error.message.includes(value),
        );
    }
});
