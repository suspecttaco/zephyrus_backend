import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SESSION_CONFIG } from "../src/application/session-config.js";
import { captureConsole } from "./support/auth-support.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import {
    consent,
    cookieNamed,
    googleDependencies,
    outcomeOf,
    returnFromGoogle,
    startGoogleFlow,
    withGoogleRig,
} from "./support/google-support.js";
import { startFakeGoogle } from "../scripts/fake-google/server.js";

const bodyOf = async (response: Response): Promise<unknown> => response.json();

void test("N95 R2: sin Google configurado providers dice false y las rutas responden 404", async () => {
    const app = await startAuthTestApp();
    try {
        const providers = await fetch(`${app.baseURL}/api/v1/auth/providers`);
        assert.equal(providers.status, 200);
        assert.deepEqual(await bodyOf(providers), { google: false });
        for (const path of ["start", "callback?state=x&code=y"]) {
            const response = await fetch(`${app.baseURL}/api/v1/auth/google/${path}`, { redirect: "manual" });
            assert.equal(response.status, 404, path);
            assert.deepEqual(response.headers.getSetCookie(), []);
        }
    } finally {
        await app.close();
    }
});

void test("N95 R3, R31: start redirige a Google con la cookie firmada y providers dice true", () =>
    withGoogleRig(async (rig) => {
        const providers = await fetch(`${rig.app.baseURL}/api/v1/auth/providers`);
        assert.deepEqual(await bodyOf(providers), { google: true });
        const { response, authorizationUrl } = await startGoogleFlow(rig.app.baseURL);
        const [cookie] = response.headers.getSetCookie();
        for (const attribute of ["HttpOnly", "SameSite=Lax", "Path=/api/v1/auth/google", "Max-Age=600"]) {
            assert.ok(cookie.includes(attribute), attribute);
        }
        assert.equal(response.headers.get("cache-control"), "no-store");
        const url = new URL(authorizationUrl);
        assert.equal(url.origin, rig.fake.issuer);
        assert.equal(url.searchParams.get("code_challenge_method"), "S256");
        assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:4200/api/v1/auth/google/callback");
        const csp = (await fetch(`${rig.app.baseURL}/api/v1/auth/providers`)).headers.get("content-security-policy");
        assert.ok(!csp?.includes("google"));
        assert.equal((await fetch(`${rig.app.baseURL}/api/v1/auth/google/start?next=/x`)).status, 400);
        const post = await fetch(`${rig.app.baseURL}/api/v1/auth/google/callback`, { method: "POST" });
        assert.equal(post.status, 405);
    }));

void test("N95 R3: con cookies seguras la del flujo también lo es", async () => {
    const fake = await startFakeGoogle();
    const app = await startAuthTestApp({
        sessions: { config: DEFAULT_SESSION_CONFIG, cookieSecure: true },
        overrides: { google: googleDependencies(fake) },
    });
    try {
        const { response } = await startGoogleFlow(app.baseURL);
        assert.ok(response.headers.getSetCookie()[0].endsWith("; Secure"));
    } finally {
        await app.close();
        await fake.close();
    }
});

void test("N95 R4, R7: sin cookie, manipulada, caducada o con otro state no se llama a Google y la cookie se borra", () =>
    withGoogleRig(async (rig) => {
        const flow = await startGoogleFlow(rig.app.baseURL);
        const callback = await consent(flow.authorizationUrl);
        const otherState = new URL(callback);
        otherState.searchParams.set("state", "otro");
        const repeated = new URL(callback);
        repeated.searchParams.append("state", "otro");
        const attempts = [
            await returnFromGoogle(rig.app.baseURL, callback),
            await returnFromGoogle(rig.app.baseURL, callback, `${flow.flowCookie}x`),
            await returnFromGoogle(rig.app.baseURL, otherState, flow.flowCookie),
            await returnFromGoogle(rig.app.baseURL, repeated, flow.flowCookie),
        ];
        rig.clock.advance(601);
        attempts.push(await returnFromGoogle(rig.app.baseURL, callback, flow.flowCookie));
        for (const response of attempts) {
            assert.equal(outcomeOf(response), "error=sesion_expirada");
            assert.equal(cookieNamed(response, "zx_refresh"), undefined);
            assert.ok(response.headers.getSetCookie().some((line) => line.startsWith("zx_google=; ")));
        }
        assert.equal(rig.fake.requests.token, 0);
    }));

void test("N95 R16, R5, R8: cancelar y un fallo de Google vuelven con su código sin registrar secretos", () =>
    withGoogleRig(async (rig) => {
        const logs = captureConsole();
        try {
            const cancelled = await rig.enter({ cancel: true });
            assert.equal(cancelled.outcome, "error=cancelado");
            assert.equal(rig.fake.requests.token, 0);

            rig.fake.setFault("signature");
            const failed = await rig.enter();
            assert.equal(failed.outcome, "error=google_fallo");
            assert.equal(failed.refresh, undefined);
            const written = logs.output();
            assert.ok(written.includes("google_sign_in_failed"));
            const secrets = [
                failed.callback.searchParams.get("code"),
                failed.callback.searchParams.get("state"),
                failed.flow.flowCookie,
                "fake-secret",
            ];
            for (const secret of secrets) assert.ok(secret && !written.includes(secret));
        } finally {
            logs.restore();
        }
    }));

void test("N95 R9: superado el límite por IP se responde demasiados_intentos sin llamar a Google", () =>
    withGoogleRig(
        async (rig) => {
            rig.fake.setFault("signature");
            assert.equal((await rig.enter()).outcome, "error=google_fallo");
            assert.equal((await rig.enter()).outcome, "error=google_fallo");
            assert.equal((await rig.enter()).outcome, "error=demasiados_intentos");
            assert.equal(rig.fake.requests.token, 2);
        },
        { rateLimitPerIp: 2 },
    ));
