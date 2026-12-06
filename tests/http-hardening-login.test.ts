import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { AttemptGuardedLogin } from "../src/application/use-cases/attempt-guarded-login.js";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { InvalidCredentialsError, TooManyAttemptsError } from "../src/domain/errors.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import { fastPasswordHasher } from "./support/hasher-support.js";
import { createMemoryRepositories, readJson } from "./helpers.js";
import { manualClock } from "./support/login-throttle-support.js";
import type { ManualClock } from "./support/login-throttle-support.js";

const EMAIL = "ana@example.com";
const PASSWORD = "Clave1234";
const WRONG = "Incorrecta99";
const CONFIG = { maxAttempts: 5, maxAttemptsPerIp: 20, windowSeconds: 900 };

async function withApp(body: (app: AuthTestApp, clock: ManualClock) => Promise<void>): Promise<void> {
    const clock = manualClock();
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(clock.now), CONFIG);
    const app = await startAuthTestApp({ loginThrottle: throttle });
    try {
        assert.equal((await app.register({ email: EMAIL, password: PASSWORD, name: "Ana" })).status, 201);
        await body(app, clock);
    } finally {
        await app.close();
    }
}

const fail = (app: AuthTestApp, email = EMAIL, headers: Record<string, string> = {}): Promise<Response> =>
    fetch(`${app.baseURL}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ email, password: WRONG }),
    });

const retryAfter = (response: Response): number => Number(response.headers.get("retry-after"));

void test("cinco fallos dan 401 y desde el sexto 429 con Retry-After, también con la contraseña correcta y sin tocar bcrypt", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 5; i += 1) assert.equal((await fail(app)).status, 401);
        app.hasher.calls.verify.length = 0;
        const blocked = await app.login({ email: EMAIL, password: PASSWORD });
        assert.equal(blocked.status, 429);
        assert.ok(Number.isInteger(retryAfter(blocked)) && retryAfter(blocked) >= 1 && retryAfter(blocked) <= 900);
        assert.deepEqual(app.hasher.calls.verify, []);
    });
});

void test("cuatro fallos, un éxito y cuatro fallos más no bloquean: el contador cuenta fallos consecutivos", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 4; i += 1) assert.equal((await fail(app)).status, 401);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
        for (let i = 0; i < 4; i += 1) assert.equal((await fail(app)).status, 401);
    });
});

void test("las peticiones de validación inválida no cuentan como fallo", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 4; i += 1) assert.equal((await fail(app)).status, 401);
        for (let i = 0; i < 5; i += 1) assert.equal((await app.login({ email: EMAIL })).status, 400);
        assert.equal((await fail(app)).status, 401);
        assert.equal((await fail(app)).status, 429);
    });
});

void test("Retry-After baja con el reloj y los intentos bloqueados no prolongan el bloqueo", async () => {
    await withApp(async (app, clock) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        const first = await fail(app);
        assert.equal(first.status, 429);
        assert.equal(retryAfter(first), 900);
        clock.advance(300_000);
        for (let i = 0; i < 3; i += 1) assert.equal((await fail(app)).status, 429);
        const later = await fail(app);
        assert.equal(retryAfter(later), 600);
        clock.advance(599_000);
        assert.equal((await fail(app)).status, 429);
        assert.equal(retryAfter(await fail(app)), 1);
    });
});

void test("transcurrida la ventana el login correcto da 200, el contador queda a cero y hacen falta cinco fallos más", async () => {
    await withApp(async (app, clock) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        assert.equal((await fail(app)).status, 429);
        clock.advance(900_000);
        assert.equal((await app.login({ email: EMAIL, password: PASSWORD })).status, 200);
        for (let i = 0; i < 5; i += 1) assert.equal((await fail(app)).status, 401);
        assert.equal((await fail(app)).status, 429);
    });
});

void test("los fallos de un correo no bloquean a otro correo desde la misma IP", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 5; i += 1) await fail(app);
        assert.equal((await fail(app)).status, 429);
        assert.equal((await fail(app, "otra@example.com")).status, 401);
    });
});

void test("otra IP con el mismo correo conserva su propio contador", async () => {
    const clock = manualClock();
    const throttle = new LoginThrottle(new MemoryLoginAttemptStore(clock.now), CONFIG);
    const repos = createMemoryRepositories();
    const hasher = fastPasswordHasher();
    const guarded = new AttemptGuardedLogin(new LoginUser(repos.userRepository, hasher), throttle);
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

void test("mayúsculas y espacios en el correo comparten contador con el correo normalizado", async () => {
    await withApp(async (app) => {
        const variants = [
            "ANA@EXAMPLE.COM",
            " ana@example.com ",
            "Ana@Example.com",
            "ana@example.com",
            " ANA@example.com",
        ];
        for (const variant of variants) assert.equal((await fail(app, variant)).status, 401);
        assert.equal((await fail(app, "ana@example.com")).status, 429);
        assert.equal((await fail(app, "ANA@EXAMPLE.COM")).status, 429);
    });
});

void test("cambiar X-Forwarded-For en cada intento no esquiva el bloqueo", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 5; i += 1) {
            assert.equal((await fail(app, EMAIL, { "x-forwarded-for": `198.51.100.${String(i + 1)}` })).status, 401);
        }
        const blocked = await fail(app, EMAIL, { "x-forwarded-for": "203.0.113.99" });
        assert.equal(blocked.status, 429);
        assert.equal((await fail(app, EMAIL, { "x-real-ip": "192.0.2.7", forwarded: "for=192.0.2.8" })).status, 429);
    });
});

void test("el 429 es idéntico para un correo registrado y uno inexistente", async () => {
    await withApp(async (app) => {
        for (let i = 0; i < 5; i += 1) {
            await fail(app);
            await fail(app, "fantasma@example.com");
        }
        const known = await fail(app);
        const unknown = await fail(app, "fantasma@example.com");
        assert.equal(known.status, 429);
        assert.equal(unknown.status, 429);
        assert.equal(retryAfter(known), retryAfter(unknown));
        assert.equal(known.headers.get("cache-control"), unknown.headers.get("cache-control"));
        assert.deepEqual(await readJson(known), await readJson(unknown));
    });
});
