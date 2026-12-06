import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { createBcryptPasswordHasher } from "../src/infrastructure/security/bcrypt-password-hasher.js";
import {
    DEFAULT_PASSWORD_HASHING_CONFIG,
    loadPasswordHashingConfig,
} from "../src/infrastructure/security/password-hashing-config.js";

void test("sin variable o vacía el costo es 12", () => {
    assert.deepEqual(DEFAULT_PASSWORD_HASHING_CONFIG, { cost: 12 });
    assert.deepEqual(loadPasswordHashingConfig({}), { cost: 12 });
    assert.deepEqual(loadPasswordHashingConfig({ PASSWORD_HASH_COST: "" }), { cost: 12 });
});

void test("los límites 12 y 15 se aceptan", () => {
    assert.deepEqual(loadPasswordHashingConfig({ PASSWORD_HASH_COST: "12" }), { cost: 12 });
    assert.deepEqual(loadPasswordHashingConfig({ PASSWORD_HASH_COST: "15" }), { cost: 15 });
});

void test("la configuración cargada nunca baja de 12", () => {
    for (const value of ["0", "4", "9", "10", "11"]) {
        assert.throws(() => loadPasswordHashingConfig({ PASSWORD_HASH_COST: value }), ConfigError);
    }
});

for (const value of ["10", "11", "16", "abc", "12.5", "1e1", " ", " 12", "-12", "0x0c"]) {
    void test(`PASSWORD_HASH_COST="${value}" lanza ConfigError con el nombre y sin el valor`, () => {
        assert.throws(
            () => loadPasswordHashingConfig({ PASSWORD_HASH_COST: value }),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.ok(error.message.includes("PASSWORD_HASH_COST"));
                assert.ok(!error.message.includes(`"${value}"`) && !error.message.endsWith(` ${value}`));
                return true;
            },
        );
    });
}

void test("las variables antiguas de argon2 se ignoran sin error", () => {
    assert.deepEqual(
        loadPasswordHashingConfig({
            PASSWORD_HASH_MEMORY_KIB: "abc",
            PASSWORD_HASH_TIME_COST: "abc",
            PASSWORD_HASH_PARALLELISM: "abc",
        }),
        { cost: 12 },
    );
});

void test("el constructor acepta costos 4 a 15 y rechaza 3 y 16", () => {
    assert.doesNotThrow(() => createBcryptPasswordHasher({ cost: 4 }));
    assert.doesNotThrow(() => createBcryptPasswordHasher({ cost: 15 }));
    for (const cost of [3, 16, 4.5, Number.NaN, -1]) {
        assert.throws(() => createBcryptPasswordHasher({ cost }), ConfigError, String(cost));
    }
});
