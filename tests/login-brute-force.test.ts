import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { AttemptGuardedLogin } from "../src/application/use-cases/attempt-guarded-login.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { InvalidCredentialsError, PersistenceUnavailableError, TooManyAttemptsError } from "../src/domain/errors.js";
import { FallbackLoginAttemptStore } from "../src/infrastructure/security/fallback-login-attempt-store.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { RedisLoginAttemptStore } from "../src/infrastructure/security/redis-login-attempt-store.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { fastPasswordHasher, spyHasher } from "./support/hasher-support.js";
import { createMemoryRepositories, readJson, startTestApp } from "./helpers.js";
import { fakeRedis, manualClock } from "./support/login-throttle-support.js";

const EMAIL = "ana@example.com";
const PASSWORD = "Clave1234";
const WRONG = "Incorrecta99";
const CONFIG = { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: 900 };

async function withApp(throttle: LoginThrottle | undefined, body: (app: AuthTestApp) => Promise<void>): Promise<void> {
    const app = await startAuthTestApp(throttle ? { loginThrottle: throttle } : {});
    try {
        const registered = await app.register({ email: EMAIL, password: PASSWORD, name: "Ana" });
        assert.equal(registered.status, 201);
        await body(app);
    } finally {
        await app.close();
    }
}

function clocked() {
    const clock = manualClock();
    const store = new MemoryLoginAttemptStore(clock.now);
    return { clock, store, throttle: new LoginThrottle(store, CONFIG) };
}

const fail = (app: AuthTestApp, email = EMAIL): Promise<Response> => app.login({ email, password: WRONG });

void test("5 fallos dan 401 y el sexto intento, incluso con la contraseña correcta, da 429 sin tocar bcrypt ni el repositorio", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 5; i += 1) assert.equal((await fail(app)).status, 401);
        app.hasher.calls.verify.length = 0;
        const findByEmail = app.repos.userRepository.findByEmail.bind(app.repos.userRepository);
        let lookups = 0;
        app.repos.userRepository.findByEmail = (email) => {
            lookups += 1;
            return findByEmail(email);
        };
        const blocked = await app.login({ email: EMAIL, password: PASSWORD });
        assert.equal(blocked.status, 429);
        assert.equal(lookups, 0);
        assert.deepEqual(app.hasher.calls.verify, []);
    });
});

void test("el 429 lleva Retry-After entero, no-store y el envelope sin details", async () => {
    const { clock, throttle } = clocked();
    await withApp(throttle, async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        const blocked = await fail(app);
        assert.equal(blocked.status, 429);
        assert.equal(blocked.headers.get("retry-after"), "900");
        assert.match(blocked.headers.get("cache-control") ?? "", /no-store/);
        assert.deepEqual(await readJson(blocked), {
            error: { code: "too_many_requests", message: "Too many login attempts. Try again later." },
        });
        clock.advance(100_000);
        assert.equal((await fail(app)).headers.get("retry-after"), "800");
    });
});

void test("cuerpo y Retry-After del 429 son iguales para un correo existente y uno inexistente", async () => {
    const { throttle } = clocked();
    await withApp(throttle, async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        for (let i = 0; i < 5; i += 1) await fail(app, "ghost@example.com");
        const known = await fail(app);
        const unknown = await fail(app, "ghost@example.com");
        assert.equal(known.status, 429);
        assert.equal(unknown.status, 429);
        assert.deepEqual(await readJson(known), await readJson(unknown));
        assert.equal(known.headers.get("retry-after"), unknown.headers.get("retry-after"));
    });
});

void test("los fallos de un correo inexistente también cuentan", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 5; i += 1) assert.equal((await fail(app, "ghost@example.com")).status, 401);
        assert.equal((await fail(app, "ghost@example.com")).status, 429);
    });
});

void test("otro correo desde la misma IP no queda bloqueado por los fallos de un correo", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        assert.equal((await fail(app)).status, 429);
        assert.equal((await fail(app, "other@example.com")).status, 401);
    });
});

void test("20 fallos de una IP con correos distintos bloquean a esa IP", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 20; i += 1) assert.equal((await fail(app, `u${String(i)}@example.com`)).status, 401);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 429);
    });
});

void test("el mismo correo desde otra IP no está bloqueado", async () => {
    const { throttle } = clocked();
    const repos = createMemoryRepositories();
    const hasher = fastPasswordHasher();
    const loginUser = new LoginUser(repos.userRepository, hasher);
    const guarded = new AttemptGuardedLogin(loginUser, throttle);
    await new RegisterUser(repos.userRepository, hasher).execute({ email: EMAIL, password: PASSWORD, name: "Ana" });
    for (let i = 0; i < 5; i += 1) {
        await assert.rejects(
            guarded.execute({ email: EMAIL, password: WRONG, ip: "203.0.113.1" }),
            InvalidCredentialsError,
        );
    }
    await assert.rejects(
        guarded.execute({ email: EMAIL, password: PASSWORD, ip: "203.0.113.1" }),
        TooManyAttemptsError,
    );
    const user = await guarded.execute({ email: EMAIL, password: PASSWORD, ip: "198.51.100.2" });
    assert.equal(user.email.toString(), EMAIL);
});

void test("la ventana se reinicia al expirar y el intento vuelve a evaluarse", async () => {
    const { clock, throttle } = clocked();
    await withApp(throttle, async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 429);
        clock.advance(900_000);
        assert.equal((await fail(app)).status, 401);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
    });
});

void test("un éxito reinicia el contador del correo: 4 fallos, éxito y 4 fallos no dan 429", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 4; i += 1) assert.equal((await fail(app)).status, 401);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
        for (let i = 0; i < 4; i += 1) assert.equal((await fail(app)).status, 401);
        assert.equal((await fail(app)).status, 401);
        assert.equal((await fail(app)).status, 429);
    });
});

void test("el éxito no baja el contador por IP", async () => {
    const { store, throttle } = clocked();
    await withApp(throttle, async (app) => {
        for (let i = 0; i < 3; i += 1) await fail(app);
        await app.login({ email: EMAIL, password: PASSWORD });
        const counts = [...(store as unknown as { entries: Map<string, { count: number }> }).entries]
            .filter(([key]) => key.startsWith("auth:login:i:"))
            .map(([, entry]) => entry.count);
        assert.deepEqual(counts, [3]);
    });
});

void test("los cuerpos inválidos no cuentan: 20 respuestas 400 y 422 no producen 429", async () => {
    await withApp(undefined, async (app) => {
        for (let i = 0; i < 20; i += 1) assert.equal((await app.login({})).status, 400);
        for (let i = 0; i < 5; i += 1)
            assert.equal((await app.login({ email: "no-es-correo", password: "x" })).status, 400);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
    });
});

void test("un solo fallo no produce 429 y el cuerpo vacío sigue dando 400", async () => {
    await withApp(undefined, async (app) => {
        assert.equal((await fail(app)).status, 401);
        assert.equal((await app.login({})).status, 400);
    });
});

void test("un error de infraestructura no cuenta como intento fallido", async () => {
    await withApp(undefined, async (app) => {
        const findByEmail = app.repos.userRepository.findByEmail.bind(app.repos.userRepository);
        app.repos.userRepository.findByEmail = () => Promise.reject(new PersistenceUnavailableError("db down"));
        for (let i = 0; i < 6; i += 1) assert.equal((await fail(app)).status, 503);
        app.repos.userRepository.findByEmail = findByEmail;
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
    });
});

void test("con Redis falso que lanza el login responde 401, 200 y 429 sin 5xx usando memoria", async () => {
    const clock = manualClock();
    const redis = fakeRedis(clock);
    redis.failing = true;
    const throttle = new LoginThrottle(
        new FallbackLoginAttemptStore({
            primary: new RedisLoginAttemptStore(redis),
            fallback: new MemoryLoginAttemptStore(clock.now),
            isPrimaryUp: () => redis.state() === "up",
            warn: () => undefined,
        }),
        CONFIG,
    );
    await withApp(throttle, async (app) => {
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
        for (let i = 0; i < 5; i += 1) assert.equal((await fail(app)).status, 401);
        assert.equal((await fail(app)).status, 429);
        assert.equal(redis.keys.size, 0);
    });
});

void test("con Redis falso disponible los contadores viven en Redis con prefijo y TTL", async () => {
    const clock = manualClock();
    const redis = fakeRedis(clock);
    const throttle = new LoginThrottle(new RedisLoginAttemptStore(redis), CONFIG);
    await withApp(throttle, async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        assert.equal((await fail(app)).status, 429);
        assert.equal(redis.keys.size, 2);
        for (const [key, entry] of redis.keys) {
            assert.ok(key.startsWith("auth:login:"));
            assert.notEqual(entry.expiresAt, undefined);
        }
    });
});

void test("una app con las dependencias por defecto ya limita y dos apps no comparten estado", async () => {
    const first = await startTestApp();
    const second = await startTestApp();
    try {
        const post = (base: string): Promise<Response> =>
            fetch(`${base}/api/v1/auth/login`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ email: EMAIL, password: WRONG }),
            });
        for (let i = 0; i < 5; i += 1) assert.equal((await post(first.baseURL)).status, 401);
        assert.equal((await post(first.baseURL)).status, 429);
        assert.equal((await post(second.baseURL)).status, 401);
    } finally {
        await first.close();
        await second.close();
    }
});

void test("spyHasher no se invoca cuando el límite rechaza antes de verificar", async () => {
    const { throttle } = clocked();
    const spy = spyHasher(fastPasswordHasher());
    const guarded = new AttemptGuardedLogin(new LoginUser(createMemoryRepositories().userRepository, spy), throttle);
    for (let i = 0; i < 5; i += 1) await throttle.recordFailure(EMAIL, "203.0.113.1");
    spy.calls.verify.length = 0;
    await assert.rejects(
        guarded.execute({ email: EMAIL, password: PASSWORD, ip: "203.0.113.1" }),
        TooManyAttemptsError,
    );
    assert.deepEqual(spy.calls.verify, []);
});
