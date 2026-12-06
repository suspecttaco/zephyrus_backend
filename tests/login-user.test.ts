import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { User } from "../src/domain/entities/user.js";
import { InvalidCredentialsError } from "../src/domain/errors.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { fastPasswordHasher, spyHasher } from "./support/hasher-support.js";

async function setup() {
    const hasher = spyHasher(fastPasswordHasher());
    const users = new InMemoryUserRepository();
    const user = User.create({
        id: randomUUID(),
        email: "ana@example.com",
        passwordHash: await hasher.hash("Clave1234"),
        name: "Ana",
    });
    await users.save(user);
    const login = new LoginUser(users, hasher);
    await login.execute({ email: "ana@example.com", password: "Clave1234" });
    hasher.calls.hash.length = 0;
    hasher.calls.verify.length = 0;
    return { login, hasher, user };
}

const fail = (login: LoginUser, email: string, password: string): Promise<InvalidCredentialsError> =>
    login.execute({ email, password }).then(
        () => assert.fail("expected a failure"),
        (error: unknown) => {
            assert.ok(error instanceof InvalidCredentialsError);
            return error;
        },
    );

void test("R4: clave incorrecta lleva el motivo bad_password y el id del usuario", async () => {
    const { login, user } = await setup();
    const error = await fail(login, "ana@example.com", "Incorrecta99");
    assert.deepEqual([error.reason, error.userId, error.message], ["bad_password", user.id, "invalid credentials"]);
});

void test("R4: correo inexistente lleva unknown_subject sin usuario y el mismo mensaje", async () => {
    const { login } = await setup();
    const error = await fail(login, "ghost@example.com", "Incorrecta99");
    assert.deepEqual([error.reason, error.userId, error.message], ["unknown_subject", null, "invalid credentials"]);
});

void test("R4/R17: ambas ramas verifican una vez contra un hash y cuestan lo mismo en llamadas al hasher", async () => {
    const { login, hasher } = await setup();
    await fail(login, "ana@example.com", "Incorrecta99");
    const known = hasher.calls.verify.length;
    hasher.calls.verify.length = 0;
    await fail(login, "ghost@example.com", "Incorrecta99");
    assert.equal(known, 1);
    assert.equal(hasher.calls.verify.length, 1);
});

void test("R4: InvalidCredentialsError sin argumentos conserva los valores por defecto", () => {
    const error = new InvalidCredentialsError("invalid credentials");
    assert.deepEqual([error.reason, error.userId], ["bad_password", null]);
});
