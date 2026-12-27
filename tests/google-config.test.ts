import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { loadGoogleConfig } from "../src/infrastructure/google/google-config.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";

const CLIENT = { GOOGLE_AUTH_CLIENT_ID: "id.apps.example", GOOGLE_AUTH_CLIENT_SECRET: "secreto-de-cliente" };
const FULL = { ...CLIENT, APP_PUBLIC_URL: "https://app.example.test/" };

const failsNaming = (env: NodeJS.ProcessEnv, variable: string) => {
    assert.throws(
        () => loadGoogleConfig(env),
        (error: unknown) => {
            assert.ok(error instanceof ConfigError);
            assert.ok(error.message.includes(variable), error.message);
            for (const value of Object.values(env)) {
                if (value && value !== "production") assert.ok(!error.message.includes(value), error.message);
            }
            return true;
        },
    );
};

void test("N95 R2: sin variables no hay Google y con una sola el arranque falla sin mostrar valores", () => {
    assert.equal(loadGoogleConfig({}), undefined);
    assert.equal(loadGoogleConfig({ GOOGLE_AUTH_CLIENT_ID: " ", GOOGLE_AUTH_CLIENT_SECRET: "" }), undefined);
    failsNaming({ ...FULL, GOOGLE_AUTH_CLIENT_SECRET: "" }, "GOOGLE_AUTH_CLIENT_SECRET");
    failsNaming({ ...FULL, GOOGLE_AUTH_CLIENT_ID: "" }, "GOOGLE_AUTH_CLIENT_ID");
});

void test("N95 R1: con credenciales APP_PUBLIC_URL es obligatoria y https en producción, sin depender del correo", () => {
    failsNaming({ ...CLIENT, MAIL_DRIVER: "none" }, "APP_PUBLIC_URL");
    failsNaming({ ...CLIENT, APP_PUBLIC_URL: "no-es-una-url" }, "APP_PUBLIC_URL");
    failsNaming({ ...CLIENT, APP_PUBLIC_URL: "http://app.example.test", NODE_ENV: "production" }, "APP_PUBLIC_URL");
    const config = loadGoogleConfig({ ...FULL, NODE_ENV: "production" });
    assert.ok(config);
    assert.equal(config.publicUrl, "https://app.example.test");
    assert.equal(config.rateLimitPerIp, 30);
    assert.equal(config.endpoints.authorization, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.deepEqual(config.endpoints.issuers, ["https://accounts.google.com", "accounts.google.com"]);
    assert.ok(!`${inspect(config)}${JSON.stringify(config)}`.includes("secreto-de-cliente"));
});

void test("N95 R9: el límite por IP se configura con un entero positivo", () => {
    assert.equal(loadGoogleConfig({ ...FULL, GOOGLE_AUTH_RATE_LIMIT_IP_MAX: "7" })?.rateLimitPerIp, 7);
    failsNaming({ ...FULL, GOOGLE_AUTH_RATE_LIMIT_IP_MAX: "0" }, "GOOGLE_AUTH_RATE_LIMIT_IP_MAX");
    failsNaming({ ...FULL, GOOGLE_AUTH_RATE_LIMIT_IP_MAX: "muchos" }, "GOOGLE_AUTH_RATE_LIMIT_IP_MAX");
});

void test("N95 R30: el emisor alternativo solo admite bucle local y en producción aborta el arranque", () => {
    const issuer = "http://127.0.0.1:4599";
    assert.deepEqual(loadGoogleConfig({ ...FULL, GOOGLE_AUTH_ISSUER_URL: issuer })?.endpoints, {
        authorization: `${issuer}/authorize`,
        token: `${issuer}/token`,
        certs: `${issuer}/certs`,
        issuers: [issuer],
    });
    const production = { NODE_ENV: "production", GOOGLE_AUTH_ISSUER_URL: issuer };
    failsNaming({ ...FULL, ...production }, "GOOGLE_AUTH_ISSUER_URL");
    failsNaming(production, "GOOGLE_AUTH_ISSUER_URL");
    failsNaming({ ...FULL, GOOGLE_AUTH_ISSUER_URL: "https://google.atacante.test" }, "GOOGLE_AUTH_ISSUER_URL");
});
