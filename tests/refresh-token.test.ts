import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { REFRESH_TOKEN_PATTERN, generateRefreshToken, hashRefreshToken } from "../src/domain/refresh-token.js";

void test("R10: el token tiene 43 caracteres base64url y es unico", () => {
    const tokens = new Set(Array.from({ length: 200 }, generateRefreshToken));
    assert.equal(tokens.size, 200);
    for (const token of tokens) {
        assert.equal(token.length, 43);
        assert.match(token, REFRESH_TOKEN_PATTERN);
    }
});

void test("R10: el hash es SHA-256 hexadecimal, estable y distinto del token", () => {
    const token = generateRefreshToken();
    const hash = hashRefreshToken(token);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(hash, createHash("sha256").update(token).digest("hex"));
    assert.equal(hash, hashRefreshToken(token));
    assert.notEqual(hash, token);
    const lastChar = token.slice(42);
    const otherChar = lastChar === "A" ? "B" : "A";
    assert.notEqual(hashRefreshToken(`${token.slice(0, 42)}${otherChar}`), hash);
});

const matches = (value: string): boolean => REFRESH_TOKEN_PATTERN.test(value);

void test("R3: el patron rechaza longitudes y caracteres fuera de base64url", () => {
    assert.equal(matches("a".repeat(42)), false);
    assert.equal(matches("a".repeat(44)), false);
    assert.equal(matches(`${"a".repeat(42)}=`), false);
    assert.equal(matches(`${"a".repeat(42)}+`), false);
    assert.equal(matches(`${"a".repeat(42)}\n`), false);
    assert.equal(matches(`${"a".repeat(41)}-_`), true);
});
