import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deriveGoogleFlowKey } from "../../src/application/google-flow-state.js";
import { User } from "../../src/domain/entities/user.js";
import { loadGoogleConfig } from "../../src/infrastructure/google/google-config.js";
import { createGoogleIdentityProvider } from "../../src/infrastructure/google/google-identity-provider.js";
import type { GoogleDependencies } from "../../src/presentation/app.js";
import { startFakeGoogle } from "../../scripts/fake-google/server.js";
import type { FakeGoogle } from "../../scripts/fake-google/server.js";
import { RIG_PASSWORD, startAccountRig } from "./account-rig.js";
import type { AccountRig } from "./account-rig.js";

export const APP_URL = "http://localhost:4200";
export const FLOW_KEY = deriveGoogleFlowKey(new TextEncoder().encode("google-flow-test-secret-0123456789"));

export function googleEnv(issuer: string): NodeJS.ProcessEnv {
    return {
        GOOGLE_AUTH_CLIENT_ID: "fake-client",
        GOOGLE_AUTH_CLIENT_SECRET: "fake-secret",
        APP_PUBLIC_URL: APP_URL,
        GOOGLE_AUTH_ISSUER_URL: issuer,
    };
}

export function fakeProvider(fake: FakeGoogle, timeoutMs?: number) {
    const config = loadGoogleConfig(googleEnv(fake.issuer));
    assert.ok(config);
    return createGoogleIdentityProvider(config, { timeoutMs });
}

export function googleDependencies(
    fake: FakeGoogle,
    options: { rateLimitPerIp?: number; timeoutMs?: number } = {},
): GoogleDependencies {
    return {
        provider: fakeProvider(fake, options.timeoutMs),
        publicUrl: APP_URL,
        stateKey: FLOW_KEY,
        rateLimitPerIp: options.rateLimitPerIp ?? 1000,
    };
}

export interface Consent {
    email?: string;
    name?: string;
    sub?: string;
    verified?: boolean;
    hd?: string;
    cancel?: boolean;
}

// Hace de usuario en la pantalla del doble y devuelve la URL de retorno a la que Google mandaría el navegador.
export async function consent(authorizationUrl: string, choice: Consent = {}): Promise<URL> {
    const url = new URL(authorizationUrl);
    const form = new URLSearchParams(url.searchParams);
    form.set("email", choice.email ?? "persona@gmail.com");
    form.set("name", choice.name ?? "Persona de Prueba");
    form.set("sub", choice.sub ?? "google-sub-1");
    if (choice.verified !== false) form.set("email_verified", "true");
    if (choice.hd) form.set("hd", choice.hd);
    form.set("decision", choice.cancel ? "cancel" : "continue");
    const response = await fetch(`${url.origin}${url.pathname}`, { method: "POST", body: form, redirect: "manual" });
    assert.equal(response.status, 303);
    return new URL(response.headers.get("location") ?? "");
}

export function cookieNamed(response: Response, name: string): string | undefined {
    const line = response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));
    const value = line?.slice(name.length + 1, line.indexOf(";"));
    return value === "" ? undefined : value;
}

export async function startGoogleFlow(baseURL: string) {
    const response = await fetch(`${baseURL}/api/v1/auth/google/start`, { redirect: "manual" });
    assert.equal(response.status, 303);
    const flowCookie = cookieNamed(response, "zx_google");
    assert.ok(flowCookie);
    return { response, flowCookie, authorizationUrl: response.headers.get("location") ?? "" };
}

export function returnFromGoogle(baseURL: string, callback: URL, flowCookie?: string): Promise<Response> {
    return fetch(`${baseURL}${callback.pathname}${callback.search}`, {
        redirect: "manual",
        headers: flowCookie === undefined ? {} : { cookie: `zx_google=${flowCookie}` },
    });
}

export function outcomeOf(response: Response, pathname = "/acceso/google"): string {
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get("location") ?? "");
    assert.equal(location.origin, APP_URL);
    assert.equal(location.pathname, pathname);
    return location.search.slice(1);
}

export interface GoogleRigOptions {
    changeCode?: boolean;
    rateLimitPerIp?: number;
    timeoutMs?: number;
}

export async function startGoogleRig(options: GoogleRigOptions = {}) {
    const fake = await startFakeGoogle();
    const rig: AccountRig = await startAccountRig({
        changeCode: options.changeCode ?? true,
        env: { ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "1000" },
        overrides: { google: googleDependencies(fake, options) },
    });
    const { baseURL } = rig.app;

    const enter = async (choice: Consent = {}) => {
        const flow = await startGoogleFlow(baseURL);
        const callback = await consent(flow.authorizationUrl, choice);
        const response = await returnFromGoogle(baseURL, callback, flow.flowCookie);
        await rig.flush();
        return {
            flow,
            callback,
            response,
            outcome: outcomeOf(response),
            refresh: cookieNamed(response, "zx_refresh"),
        };
    };

    const accessFrom = async (refresh: string | undefined): Promise<string> => {
        assert.ok(refresh);
        const response = await fetch(`${baseURL}/api/v1/auth/refresh-token`, {
            method: "POST",
            headers: { "content-type": "application/json", cookie: `zx_refresh=${refresh}` },
            body: "{}",
        });
        assert.equal(response.status, 200);
        return ((await response.json()) as { accessToken: string }).accessToken;
    };

    const startLink = async (token: string, currentPassword: string = RIG_PASSWORD) => {
        const response = await fetch(`${baseURL}/api/v1/auth/google/link`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
            body: JSON.stringify({ currentPassword }),
        });
        assert.equal(response.status, 200);
        const flowCookie = cookieNamed(response, "zx_google");
        assert.ok(flowCookie);
        const { authorizationUrl } = (await response.json()) as { authorizationUrl: string };
        return { response, flowCookie, authorizationUrl };
    };

    const finishLink = async (flow: { authorizationUrl: string; flowCookie: string }, choice: Consent = {}) => {
        const callback = await consent(flow.authorizationUrl, choice);
        const response = await returnFromGoogle(baseURL, callback, flow.flowCookie);
        await rig.flush();
        assert.equal(cookieNamed(response, "zx_refresh"), undefined);
        return { callback, response, outcome: outcomeOf(response, "/perfil") };
    };

    return {
        ...rig,
        fake,
        enter,
        accessFrom,
        startLink,
        finishLink,
        // Cuenta creada por Google con un correo de Gmail (confirmado) y su sesión.
        signUp: async (choice: Consent = {}) => {
            const entry = await enter(choice);
            assert.equal(entry.outcome, "resultado=ok&nuevo=1");
            const token = await accessFrom(entry.refresh);
            const user = await rig.repos.userRepository.findByEmail(choice.email ?? "persona@gmail.com");
            assert.ok(user);
            return { user, token };
        },
        addAccount: async (email: string, { verified = true, password = true, google = "" } = {}) => {
            let user = User.create({
                id: randomUUID(),
                email,
                passwordHash: password ? await rig.app.hasher.hash(RIG_PASSWORD) : null,
                name: "Persona",
            });
            if (verified) user = user.verifyEmail(rig.clock.now());
            if (google) user = user.linkGoogle({ subject: google, email, linkedAt: rig.clock.now() });
            await rig.repos.userRepository.save(user);
            return user;
        },
        close: async () => {
            await rig.close();
            await fake.close();
        },
    };
}

export type GoogleRig = Awaited<ReturnType<typeof startGoogleRig>>;

export async function withGoogleRig(
    body: (rig: GoogleRig) => Promise<void>,
    options: GoogleRigOptions = {},
): Promise<void> {
    const rig = await startGoogleRig(options);
    try {
        await body(rig);
    } finally {
        await rig.close();
    }
}
