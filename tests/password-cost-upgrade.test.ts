import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { User } from "../src/domain/entities/user.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { createBcryptPasswordHasher, parseBcryptHash } from "../src/infrastructure/security/bcrypt-password-hasher.js";
import { DEFAULT_PASSWORD_HASHING_CONFIG } from "../src/infrastructure/security/password-hashing-config.js";

const PASSWORD = "SentinelPass1";
const EMAIL = "old@example.test";

async function userWithCost10(repository: InMemoryUserRepository): Promise<User> {
    const oldHash = await createBcryptPasswordHasher({ cost: 10 }).hash(PASSWORD);
    const user = User.create({ id: "old", email: EMAIL, passwordHash: oldHash, name: "Old" });
    await repository.save(user);
    return user;
}

const production = (): ReturnType<typeof createBcryptPasswordHasher> =>
    createBcryptPasswordHasher(DEFAULT_PASSWORD_HASHING_CONFIG);

void test("un hasher de costo 12 verifica un hash real de costo 10 y pide rehash", async () => {
    const hasher = production();
    const oldHash = await createBcryptPasswordHasher({ cost: 10 }).hash(PASSWORD);
    assert.equal(parseBcryptHash(oldHash)?.cost, 10);
    assert.equal(await hasher.verify(PASSWORD, oldHash), true);
    assert.equal(hasher.needsRehash(oldHash), true);
});

void test("LoginUser reescribe un hash de costo 10 a costo 12 tras un login correcto", async () => {
    const repository = new InMemoryUserRepository();
    await userWithCost10(repository);
    const result = await new LoginUser(repository, production()).execute({ email: EMAIL, password: PASSWORD });
    assert.equal(parseBcryptHash(result.passwordHash ?? "")?.cost, 12);
    assert.equal(parseBcryptHash((await repository.findById("old"))?.passwordHash ?? "")?.cost, 12);
});

void test("si el guardado del rehash falla el login sigue siendo valido", async () => {
    const repository = new InMemoryUserRepository();
    const user = await userWithCost10(repository);
    repository.save = () => Promise.reject(new Error("write failed"));
    const result = await new LoginUser(repository, production()).execute({ email: EMAIL, password: PASSWORD });
    assert.equal(result.id, user.id);
});
