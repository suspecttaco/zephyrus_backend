import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../../src/presentation/app.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { fakeClock, fingerprint, rawRequest, serve, testJwtConfig } from "../support/auth-support.js";
import type { FakeClock, RunningApp } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import type { ContractBackend } from "./repository-contract.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

const EMAIL = "ana@example.com";
const PASSWORD = "Clave1234";
const JSON_HEADERS = { "content-type": "application/json" };

export type RemoveUser = (backend: ContractBackend, userId: string) => Promise<void>;

interface ContractRun {
    backend: ContractBackend;
    running: RunningApp;
    clock: FakeClock;
    post: (path: string, body: unknown) => Promise<Response>;
    me: (token?: string) => Promise<Response>;
}

async function open(openBackend: () => Promise<ContractBackend>): Promise<ContractRun> {
    const backend = await openBackend();
    const clock = fakeClock();
    const app = createApp({
        computePool: new InlineComputePool(),
        ...backend.repos,
        ...dormantProjection(backend.repos),
        requestLogging: false,
        auth: {
            userRepository: backend.repos.userRepository,
            passwordHasher: fastPasswordHasher(),
            tokenService: createJwtTokenService(testJwtConfig(), { now: clock.now }),
        },
    });
    const running = await serve(app);
    return {
        backend,
        running,
        clock,
        post: (path, body) =>
            fetch(`${running.baseURL}${path}`, { method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) }),
        me: (token) =>
            fetch(`${running.baseURL}/api/v1/auth/me`, token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    };
}

async function close(run: ContractRun): Promise<void> {
    await run.running.close();
    await run.backend.dispose();
}

export function defineAuthHttpContract(
    name: string,
    openBackend: () => Promise<ContractBackend>,
    removeUser: RemoveUser,
): void {
    async function scenario(label: string, body: (run: ContractRun) => Promise<void>): Promise<void> {
        await test(`auth contract (${name}): ${label}`, async () => {
            const run = await open(openBackend);
            try {
                await body(run);
            } finally {
                await close(run);
            }
        });
    }

    async function registerAna(run: ContractRun): Promise<{ token: string; user: Record<string, unknown> }> {
        const response = await run.post("/api/v1/auth/register", { email: EMAIL, password: PASSWORD, name: "Ana" });
        assert.equal(response.status, 201);
        const payload = (await response.json()) as { accessToken: string; user: Record<string, unknown> };
        return { token: payload.accessToken, user: payload.user };
    }

    void scenario("register, login y me coinciden y la fila guarda un hash", async (run) => {
        const { token, user } = await registerAna(run);
        assert.deepEqual(Object.keys(user), ["id", "email", "name", "role", "createdAt", "emailVerified"]);
        const login = await run.post("/api/v1/auth/login", { email: EMAIL, password: PASSWORD });
        assert.equal(login.status, 200);
        const me = await run.me(token);
        assert.equal(me.status, 200);
        assert.deepEqual(await me.json(), user);
        const stored = await run.backend.repos.userRepository.findByEmail(EMAIL);
        assert.ok(stored);
        assert.notEqual(stored.passwordHash, PASSWORD);
    });

    void scenario("credenciales erróneas y correo inexistente dan el mismo 401", async (run) => {
        await registerAna(run);
        const request = async (email: string, password: string): Promise<string> => {
            const response = await rawRequest(run.running.baseURL, {
                method: "POST",
                path: "/api/v1/auth/login",
                headers: JSON_HEADERS,
                body: JSON.stringify({ email, password }),
            });
            assert.equal(response.status, 401);
            return fingerprint(response);
        };
        assert.equal(await request(EMAIL, "OtraClave99"), await request("nadie@example.com", "OtraClave99"));
    });

    void scenario("400, 401, 405 y health", async (run) => {
        assert.equal((await run.post("/api/v1/auth/register", { email: EMAIL })).status, 400);
        assert.equal((await run.post("/api/v1/auth/login", {})).status, 400);
        assert.equal((await run.me()).status, 401);
        assert.equal((await run.me("a.b.c")).status, 401);
        const get = await fetch(`${run.running.baseURL}/api/v1/auth/login`);
        assert.equal(get.status, 405);
        assert.equal(get.headers.get("allow"), "POST");
        assert.equal((await fetch(`${run.running.baseURL}/api/v1/health`)).status, 200);
    });

    void scenario("correo duplicado da 409 y dos registros simultáneos dan un 201 y un 409", async (run) => {
        await registerAna(run);
        const duplicate = await run.post("/api/v1/auth/register", {
            email: "ANA@example.com",
            password: PASSWORD,
            name: "Otra",
        });
        assert.equal(duplicate.status, 409);

        const body = { email: "carla@example.com", password: PASSWORD, name: "Carla" };
        const statuses = (
            await Promise.all([run.post("/api/v1/auth/register", body), run.post("/api/v1/auth/register", body)])
        )
            .map((response) => response.status)
            .sort();
        assert.deepEqual(statuses, [201, 409]);
    });

    void scenario("un usuario eliminado tras emitir el token recibe 401", async (run) => {
        const { token, user } = await registerAna(run);
        await removeUser(run.backend, user.id as string);
        const response = await run.me(token);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get("www-authenticate"), "Bearer");
    });

    void scenario("un token expirado recibe 401", async (run) => {
        const { token } = await registerAna(run);
        run.clock.advance(3600);
        assert.equal((await run.me(token)).status, 401);
    });
}
