import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { LoginUser } from "../../src/application/use-cases/login-user.js";
import { RegisterUser } from "../../src/application/use-cases/register-user.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { EmailAlreadyRegisteredError, InvalidCredentialsError } from "../../src/domain/errors.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const PASSWORD = "SentinelPass1";
const EMAIL = "ana@example.test";
const hasher = fastPasswordHasher();

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;

before(async () => {
    dataSource = await openTestDataSource();
    repos = createPostgresRepositories(dataSource);
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
});

interface CredentialRow {
    id: string;
    seq: string;
    password_hash: string;
    role: string;
    created_at: Date;
}

async function rows(): Promise<CredentialRow[]> {
    return dataSource.query<CredentialRow[]>(
        `SELECT id, seq, password_hash, role, created_at FROM users WHERE email = $1`,
        [EMAIL],
    );
}

void test("RegisterUser guarda en password_hash un hash bcrypt distinto de la contraseña", async () => {
    await new RegisterUser(repos.userRepository, hasher).execute({ email: EMAIL, password: PASSWORD, name: "Ana" });
    const [row] = await rows();
    assert.ok(row);
    assert.match(row.password_hash, /^\$2b\$/);
    assert.ok(!row.password_hash.includes(PASSWORD));
    assert.equal(row.role, "MEMBER");
    assert.equal(await hasher.verify(PASSWORD, row.password_hash), true);
});

void test("dos registros concurrentes del mismo correo dejan exactamente un éxito y un EmailAlreadyRegisteredError", async () => {
    const register = new RegisterUser(repos.userRepository, hasher);
    const outcomes = await Promise.allSettled(
        [1, 2].map(() => register.execute({ email: EMAIL, password: PASSWORD, name: "Ana" })),
    );
    assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
    const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0]?.reason instanceof EmailAlreadyRegisteredError);
    assert.equal((await rows()).length, 1);
});

void test("un correo ya registrado lanza EmailAlreadyRegisteredError", async () => {
    const register = new RegisterUser(repos.userRepository, hasher);
    await register.execute({ email: EMAIL, password: PASSWORD, name: "Ana" });
    await assert.rejects(
        register.execute({ email: EMAIL.toUpperCase(), password: PASSWORD, name: "Ana" }),
        EmailAlreadyRegisteredError,
    );
});

void test("LoginUser acepta la contraseña correcta y rechaza la errónea y al inexistente con el mismo error", async () => {
    await new RegisterUser(repos.userRepository, hasher).execute({ email: EMAIL, password: PASSWORD, name: "Ana" });
    const login = new LoginUser(repos.userRepository, hasher);
    assert.equal((await login.execute({ email: EMAIL, password: PASSWORD })).email.toString(), EMAIL);
    const errors: unknown[] = [];
    for (const input of [
        { email: EMAIL, password: "Wrong-pass1" },
        { email: "nadie@example.test", password: PASSWORD },
    ]) {
        await login.execute(input).catch((error: unknown) => errors.push(error));
    }
    assert.equal(errors.length, 2);
    for (const error of errors) {
        assert.ok(error instanceof InvalidCredentialsError);
        assert.equal(error.message, "invalid credentials");
    }
});

void test("el rehash se persiste y conserva seq, created_at y role", async () => {
    const older = fastPasswordHasher({ cost: 5 });
    await repos.userRepository.save(
        User.create({
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            email: EMAIL,
            passwordHash: await older.hash(PASSWORD),
            name: "Ana",
            role: UserRole.HOUSEHOLD_ADMIN,
        }),
    );
    const [before] = await rows();
    assert.ok(before);
    await new LoginUser(repos.userRepository, hasher).execute({ email: EMAIL, password: PASSWORD });
    const [after] = await rows();
    assert.ok(after);
    assert.notEqual(after.password_hash, before.password_hash);
    assert.equal(hasher.needsRehash(after.password_hash), false);
    assert.equal(await hasher.verify(PASSWORD, after.password_hash), true);
    assert.deepEqual(
        [after.id, after.seq, after.role, after.created_at.getTime()],
        [before.id, before.seq, before.role, before.created_at.getTime()],
    );
});

void test("un usuario con el marcador «!» no inicia sesión", async () => {
    await repos.userRepository.save(
        User.create({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: EMAIL, passwordHash: "!", name: "Off" }),
    );
    await assert.rejects(
        new LoginUser(repos.userRepository, hasher).execute({ email: EMAIL, password: PASSWORD }),
        InvalidCredentialsError,
    );
});
