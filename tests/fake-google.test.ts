import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startFakeGoogle } from "../scripts/fake-google/server.js";
import type { FakeGoogle } from "../scripts/fake-google/server.js";
import { consent } from "./support/google-support.js";

const REDIRECT = "http://localhost:4200/api/v1/auth/google/callback";
const VERIFIER = "verificador-de-prueba";

function authorizationUrl(fake: FakeGoogle, overrides: Record<string, string> = {}): string {
    const url = new URL(`${fake.issuer}/authorize`);
    url.search = new URLSearchParams({
        client_id: "fake-client",
        redirect_uri: REDIRECT,
        state: "estado",
        nonce: "nonce",
        code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
        code_challenge_method: "S256",
        ...overrides,
    }).toString();
    return url.href;
}

const redeem = (fake: FakeGoogle, code: string, overrides: Record<string, string> = {}) =>
    fetch(`${fake.issuer}/token`, {
        method: "POST",
        body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            code_verifier: VERIFIER,
            redirect_uri: REDIRECT,
            client_id: "fake-client",
            client_secret: "fake-secret",
            ...overrides,
        }),
    });

void test("N95 R30: el doble escucha en 127.0.0.1, pide consentimiento y entrega un código de un solo uso con PKCE", async () => {
    const fake = await startFakeGoogle();
    try {
        assert.match(fake.issuer, /^http:\/\/127\.0\.0\.1:\d+$/);
        const screen = await (await fetch(authorizationUrl(fake))).text();
        for (const field of ["email", "name", "sub", "email_verified", "hd", "decision"]) {
            assert.ok(screen.includes(`name="${field}"`), field);
        }
        const back = await consent(authorizationUrl(fake));
        assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
        assert.equal(back.searchParams.get("state"), "estado");
        const code = back.searchParams.get("code") ?? "";
        const tokens = (await (await redeem(fake, code)).json()) as { id_token: string };
        assert.equal(tokens.id_token.split(".").length, 3);
        assert.equal((await redeem(fake, code)).status, 400);

        const other = (await consent(authorizationUrl(fake))).searchParams.get("code") ?? "";
        assert.equal((await redeem(fake, other, { code_verifier: "otro" })).status, 400);
        const wrongSecret = await redeem(fake, "x", { client_secret: "no" });
        assert.equal(wrongSecret.status, 401);
    } finally {
        await fake.close();
    }
});

void test("N95 R30: cancelar vuelve con access_denied y no autoriza clientes ni retornos ajenos", async () => {
    const fake = await startFakeGoogle();
    try {
        const back = await consent(authorizationUrl(fake), { cancel: true });
        assert.equal(back.searchParams.get("error"), "access_denied");
        assert.equal(back.searchParams.get("code"), null);
        const rejected: Record<string, string>[] = [
            { client_id: "otro" },
            { redirect_uri: "https://atacante.test/api/v1/auth/google/callback" },
            { redirect_uri: "http://localhost:4200/otra" },
            { code_challenge_method: "plain" },
        ];
        for (const overrides of rejected) {
            assert.equal((await fetch(authorizationUrl(fake, overrides))).status, 400);
        }
    } finally {
        await fake.close();
    }
});
