import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditedLogin } from "../src/application/audited-login.js";
import { LoginThrottle } from "../src/application/login-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { AttemptGuardedLogin } from "../src/application/use-cases/attempt-guarded-login.js";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { User } from "../src/domain/entities/user.js";
import { InvalidCredentialsError, PersistenceUnavailableError, TooManyAttemptsError } from "../src/domain/errors.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { fastPasswordHasher } from "./support/hasher-support.js";
import { recordingRecorder } from "./support/security-audit.js";

const PASSWORD = "Clave1234";

async function setup(inner?: Pick<AttemptGuardedLogin, "execute">) {
    const users = new InMemoryUserRepository();
    const hasher = fastPasswordHasher();
    const user = User.create({
        id: randomUUID(),
        email: "ana@example.com",
        passwordHash: await hasher.hash(PASSWORD),
        name: "Ana",
    });
    await users.save(user);
    const store = new MemoryLoginAttemptStore();
    const throttle = new LoginThrottle(store, { maxAttempts: 2, maxAttemptsPerIp: 20, windowSeconds: 900 });
    const guarded = inner ?? new AttemptGuardedLogin(new LoginUser(users, hasher), throttle);
    const recorder = recordingRecorder();
    return { user, recorder, store, throttle, audited: new AuditedLogin(guarded as AttemptGuardedLogin, recorder) };
}

const input = (overrides: Partial<{ email: string; password: string }> = {}) => ({
    email: "ana@example.com",
    password: PASSWORD,
    ip: "10.0.0.1",
    ipAddress: "10.0.0.1",
    ...overrides,
});

void test("R4: un login valido registra login_succeeded con el usuario y la IP", async () => {
    const { audited, recorder, user } = await setup();
    assert.equal((await audited.execute(input())).id, user.id);
    assert.deepEqual(recorder.attempts, [{ action: "auth.login_succeeded", ipAddress: "10.0.0.1", actorId: user.id }]);
});

void test("R4: correo inexistente registra unknown_subject sin actor y relanza el error original", async () => {
    const { audited, recorder } = await setup();
    await assert.rejects(
        () => audited.execute(input({ email: "ghost@example.com" })),
        (error: unknown) => error instanceof InvalidCredentialsError && error.message === "invalid credentials",
    );
    assert.deepEqual(recorder.attempts, [
        {
            action: "auth.login_failed",
            ipAddress: "10.0.0.1",
            reason: "unknown_subject",
            identifier: "ghost@example.com",
            actorId: null,
        },
    ]);
});

void test("R4: clave incorrecta registra bad_password con el actor", async () => {
    const { audited, recorder, user } = await setup();
    await assert.rejects(() => audited.execute(input({ password: "Incorrecta99" })), InvalidCredentialsError);
    assert.deepEqual(recorder.attempts, [
        {
            action: "auth.login_failed",
            ipAddress: "10.0.0.1",
            reason: "bad_password",
            identifier: "ana@example.com",
            actorId: user.id,
        },
    ]);
});

void test("R4: el umbral del throttle registra login_throttled y relanza TooManyAttemptsError intacto", async () => {
    const { audited, recorder } = await setup();
    for (let i = 0; i < 2; i += 1) {
        await assert.rejects(() => audited.execute(input({ password: "Incorrecta99" })), InvalidCredentialsError);
    }
    const thrown = await audited.execute(input()).catch((error: unknown) => error);
    assert.ok(thrown instanceof TooManyAttemptsError);
    assert.equal(thrown.retryAfterSeconds, 900);
    assert.deepEqual(recorder.attempts.at(-1), {
        action: "auth.login_throttled",
        ipAddress: "10.0.0.1",
        identifier: "ana@example.com",
    });
});

void test("R4: los fallos distintos de credenciales no se registran y se relanzan", async () => {
    const boom = new PersistenceUnavailableError("db down");
    const { audited, recorder } = await setup({ execute: () => Promise.reject(boom) });
    await assert.rejects(
        () => audited.execute(input()),
        (error: unknown) => error === boom,
    );
    assert.deepEqual(recorder.attempts, []);
});

void test("R4: el decorador no consulta ni modifica el LoginThrottle por su cuenta", async () => {
    const { audited, store, user } = await setup();
    const touched: string[] = [];
    const original = {
        read: store.read.bind(store),
        increment: store.increment.bind(store),
        remove: store.remove.bind(store),
    };
    store.read = (key) => {
        touched.push("read");
        return original.read(key);
    };
    store.increment = (key, ttl) => {
        touched.push("increment");
        return original.increment(key, ttl);
    };
    store.remove = (key) => {
        touched.push("remove");
        return original.remove(key);
    };
    await audited.execute(input());
    const withDecorator = [...touched];
    touched.length = 0;
    const plain = new AttemptGuardedLogin(
        new LoginUser(await setupUsers(user), fastPasswordHasher()),
        new LoginThrottle(store, { maxAttempts: 2, maxAttemptsPerIp: 20, windowSeconds: 900 }),
    );
    await plain.execute({ email: "ana@example.com", password: PASSWORD, ip: "10.0.0.1" });
    assert.deepEqual(withDecorator, touched);
});

async function setupUsers(user: User): Promise<InMemoryUserRepository> {
    const users = new InMemoryUserRepository();
    await users.save(user);
    return users;
}
