import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { loadTrustProxy } from "../src/infrastructure/security/trust-proxy-config.js";

const load = (value?: string) => loadTrustProxy(value === undefined ? {} : { TRUST_PROXY: value });

void test("R9: ausente, vacio, false y 0 desactivan la confianza", () => {
    for (const value of [undefined, "", "  ", "false", "0"]) assert.equal(load(value), false, String(value));
});

void test("R9: un entero de 1 a 10 es el numero de saltos confiables", () => {
    for (let hops = 1; hops <= 10; hops += 1) assert.equal(load(String(hops)), hops);
    assert.equal(load(" 2 "), 2);
});

void test("R9: loopback, linklocal, uniquelocal, IP, CIDR y listas se pasan tal cual", () => {
    assert.deepEqual(load("loopback"), ["loopback"]);
    assert.deepEqual(load("uniquelocal"), ["uniquelocal"]);
    assert.deepEqual(load("linklocal"), ["linklocal"]);
    assert.deepEqual(load("10.0.0.1"), ["10.0.0.1"]);
    assert.deepEqual(load("2001:db8::1"), ["2001:db8::1"]);
    assert.deepEqual(load("10.0.0.0/8"), ["10.0.0.0/8"]);
    assert.deepEqual(load("2001:db8::/32"), ["2001:db8::/32"]);
    assert.deepEqual(load("0.0.0.0/0"), ["0.0.0.0/0"]);
    assert.deepEqual(load("loopback, 10.0.0.0/8 ,172.16.0.5"), ["loopback", "10.0.0.0/8", "172.16.0.5"]);
});

void test("R9: los valores invalidos abortan con ConfigError que nombra la variable y no repite el valor", () => {
    const invalid = [
        "true",
        "*",
        "-1",
        "1.5",
        "11",
        "100",
        "a",
        "1,",
        ",loopback",
        "loopback,,10.0.0.1",
        "10.0.0.0/33",
        "2001:db8::/129",
        "10.0.0.0/",
        "10.0.0.0/x",
        "999.1.1.1",
        "01",
        "loopback;rm",
    ];
    for (const value of invalid) {
        assert.throws(
            () => load(value),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError, value);
                assert.match(error.message, /^TRUST_PROXY /);
                assert.ok(!error.message.includes(value) || value.length <= 1, value);
                return true;
            },
            value,
        );
    }
});
