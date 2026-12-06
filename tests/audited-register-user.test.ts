import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditedRegisterUser } from "../src/application/audited-register-user.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { EmailAlreadyRegisteredError, PersistenceUnavailableError } from "../src/domain/errors.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { fastPasswordHasher } from "./support/hasher-support.js";
import { recordingRecorder } from "./support/security-audit.js";

function setup() {
    const users = new InMemoryUserRepository();
    const recorder = recordingRecorder();
    const inner = new RegisterUser(users, fastPasswordHasher());
    return { users, recorder, inner, audited: new AuditedRegisterUser(inner, recorder) };
}

const registration = { email: "ana@example.com", password: "Clave1234", name: "Ana", ipAddress: "10.0.0.1" };

void test("R5: un registro valido deja register_succeeded con el usuario creado y la IP", async () => {
    const { audited, recorder } = setup();
    const user = await audited.execute(registration);
    assert.deepEqual(recorder.attempts, [
        { action: "auth.register_succeeded", ipAddress: "10.0.0.1", actorId: user.id },
    ]);
});

void test("R5: un correo repetido deja register_failed con el identificador y relanza el error", async () => {
    const { audited, recorder } = setup();
    await audited.execute(registration);
    await assert.rejects(() => audited.execute(registration), EmailAlreadyRegisteredError);
    assert.deepEqual(recorder.attempts.at(-1), {
        action: "auth.register_failed",
        ipAddress: "10.0.0.1",
        identifier: "ana@example.com",
    });
    assert.equal(recorder.attempts.length, 2);
});

void test("R5: otros errores se relanzan sin registro y la IP no llega al caso de uso", async () => {
    const { users, recorder } = setup();
    const boom = new PersistenceUnavailableError("db down");
    const seen: unknown[] = [];
    const audited = new AuditedRegisterUser(
        {
            execute: (value: unknown) => {
                seen.push(value);
                return Promise.reject(boom);
            },
        } as unknown as RegisterUser,
        recorder,
    );
    await assert.rejects(
        () => audited.execute(registration),
        (error: unknown) => error === boom,
    );
    assert.deepEqual(recorder.attempts, []);
    assert.equal("ipAddress" in (seen[0] as object), false);
    assert.equal(await users.findByEmail("ana@example.com"), null);
});
