import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { GoogleIdentityError, googleRedirectUri } from "../src/application/google-identity-provider.js";
import { startFakeGoogle } from "../scripts/fake-google/server.js";
import type { FakeGoogle, FakeGoogleFault } from "../scripts/fake-google/server.js";
import { APP_URL, consent, fakeProvider } from "./support/google-support.js";
import type { Consent } from "./support/google-support.js";

const redirectUri = googleRedirectUri(APP_URL);
const codeVerifier = "verificador-de-prueba";
const nonce = "nonce-de-prueba";

let fake: FakeGoogle;

before(async () => {
    fake = await startFakeGoogle();
});

after(async () => {
    await fake.close();
});

async function exchange(choice: Consent = {}, expectedNonce = nonce, timeoutMs?: number) {
    const provider = fakeProvider(fake, timeoutMs);
    const url = provider.authorizationUrl({
        state: "estado",
        nonce,
        codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
        redirectUri,
    });
    const code = (await consent(url, choice)).searchParams.get("code") ?? "";
    return provider.exchange({ code, codeVerifier, redirectUri, nonce: expectedNonce });
}

const stageOf = (stage: string) => (error: unknown) => {
    assert.ok(error instanceof GoogleIdentityError);
    assert.equal(error.stage, stage);
    return true;
};

void test("N95 R3: la URL de autorización pide código, openid email profile, selector de cuenta, state, nonce y PKCE", () => {
    const url = new URL(
        fakeProvider(fake).authorizationUrl({ state: "e", nonce: "n", codeChallenge: "c", redirectUri }),
    );
    assert.equal(`${url.origin}${url.pathname}`, `${fake.issuer}/authorize`);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
        response_type: "code",
        client_id: "fake-client",
        redirect_uri: redirectUri,
        scope: "openid email profile",
        prompt: "select_account",
        state: "e",
        nonce: "n",
        code_challenge: "c",
        code_challenge_method: "S256",
    });
});

void test("N95 R5, R6: el ID token válido da la identidad y conserva si el correo está verificado", async () => {
    assert.deepEqual(await exchange({ email: "Ana@Empresa.test", hd: "empresa.test", sub: "s-1" }), {
        subject: "s-1",
        email: "ana@empresa.test",
        emailVerified: true,
        name: "Persona de Prueba",
        hostedDomain: "empresa.test",
    });
    assert.equal((await exchange({ verified: false })).emailVerified, false);
});

const REJECTED: [FakeGoogleFault, string][] = [
    ["signature", "id_token"],
    ["alg", "id_token"],
    ["aud", "id_token"],
    ["iss", "id_token"],
    ["exp", "id_token"],
    ["no-sub", "id_token"],
    ["azp", "claims"],
    ["nonce", "claims"],
    ["no-email", "claims"],
    ["token-error", "token_endpoint"],
];

for (const [fault, stage] of REJECTED) {
    void test(`N95 R5, R8: se rechaza el retorno con el fallo ${fault}`, async () => {
        fake.setFault(fault);
        try {
            await assert.rejects(exchange(), stageOf(stage));
        } finally {
            fake.setFault();
        }
    });
}

void test("N95 R5: otro nonce o un punto de token que no responde acaban en error dentro del plazo", async () => {
    await assert.rejects(exchange({}, "otro"), stageOf("claims"));
    fake.setFault("token-hang");
    try {
        await assert.rejects(exchange({}, nonce, 200), stageOf("token_endpoint"));
    } finally {
        fake.setFault();
    }
});
