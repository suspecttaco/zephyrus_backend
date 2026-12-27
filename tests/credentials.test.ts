import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import {
    DomainValidationError,
    EmailAlreadyRegisteredError,
    InvalidCredentialsError,
    UniqueConstraintViolationError,
} from "../src/domain/errors.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { parseBcryptHash } from "../src/infrastructure/security/bcrypt-password-hasher.js";
import { fastPasswordHasher, spyHasher } from "./support/hasher-support.js";

const PASSWORD = "SentinelPass1";
const EMAIL = "ana@example.test";

async function registered() {
    const repository = new InMemoryUserRepository();
    const spy = spyHasher(fastPasswordHasher());
    const user = await new RegisterUser(repository, spy).execute({ email: EMAIL, password: PASSWORD, name: "Ana" });
    spy.calls.hash.length = 0;
    spy.calls.verify.length = 0;
    spy.calls.needsRehash.length = 0;
    return { repository, spy, user };
}

async function captureConsole<T>(
    operation: () => Promise<T>,
): Promise<{ output: string; result: PromiseSettledResult<T> }> {
    const lines: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((method) =>
        mock.method(console, method, (...args: unknown[]) => {
            lines.push(args.map(String).join(" "));
        }),
    );
    try {
        const [result] = await Promise.allSettled([operation()]);
        return { output: lines.join("\n"), result };
    } finally {
        for (const spy of spies) spy.mock.restore();
    }
}

void test("JSON.stringify(user) omite passwordHash y su valor", () => {
    const user = User.create({ id: "u1", email: EMAIL, passwordHash: "$2b$opaque-value", name: "Ana" });
    const json = JSON.stringify(user);
    assert.ok(!json.includes("passwordHash"));
    assert.ok(!json.includes("opaque-value"));
    assert.deepEqual(JSON.parse(json), {
        id: "u1",
        email: EMAIL,
        name: "Ana",
        role: UserRole.MEMBER,
        createdAt: user.createdAt.toISOString(),
        emailVerified: false,
    });
    assert.equal(user.passwordHash, "$2b$opaque-value");
});

void test("withPasswordHash cambia solo el hash y no muta el original", () => {
    const original = User.create({
        id: "u1",
        email: EMAIL,
        passwordHash: "old",
        name: "Ana",
        role: UserRole.HOUSEHOLD_ADMIN,
    });
    const updated = original.withPasswordHash("new");
    assert.equal(updated.passwordHash, "new");
    assert.equal(original.passwordHash, "old");
    assert.equal(updated.id, original.id);
    assert.equal(updated.email.toString(), original.email.toString());
    assert.equal(updated.name, original.name);
    assert.equal(updated.role, UserRole.HOUSEHOLD_ADMIN);
    assert.equal(updated.createdAt, original.createdAt);
});

void test("RegisterUser guarda un hash bcrypt verificable, rol MEMBER y sin la contraseña en claro", async () => {
    const { repository, spy, user } = await registered();
    const stored = await repository.findByEmail(EMAIL);
    assert.ok(stored);
    assert.match(stored.passwordHash ?? "", /^\$2b\$/);
    assert.equal(await spy.verify(PASSWORD, stored.passwordHash ?? ""), true);
    assert.equal(user.role, UserRole.MEMBER);
    assert.ok(!JSON.stringify(Object.values(user)).includes(PASSWORD));
    assert.ok(!Object.values(user).some((value) => value === PASSWORD));
});

void test("dos registros con la misma contraseña producen hashes distintos", async () => {
    const { repository, spy } = await registered();
    const second = await new RegisterUser(repository, spy).execute({
        email: "otra@example.test",
        password: PASSWORD,
        name: "Otra",
    });
    assert.notEqual(second.passwordHash, (await repository.findByEmail(EMAIL))?.passwordHash);
});

void test("un correo repetido, con otra capitalización o espacios, lanza EmailAlreadyRegisteredError sin hashear", async () => {
    const { repository, spy } = await registered();
    for (const email of [EMAIL, "ANA@Example.TEST", `  ${EMAIL} `]) {
        await assert.rejects(
            new RegisterUser(repository, spy).execute({ email, password: PASSWORD, name: "Ana" }),
            EmailAlreadyRegisteredError,
            email,
        );
    }
    assert.deepEqual(spy.calls.hash, []);
});

void test("una contraseña vacía lanza DomainValidationError", async () => {
    await assert.rejects(
        new RegisterUser(new InMemoryUserRepository(), fastPasswordHasher()).execute({
            email: EMAIL,
            password: "",
            name: "Ana",
        }),
        DomainValidationError,
    );
});

void test("una carrera que viola la unicidad en save se traduce a EmailAlreadyRegisteredError", async () => {
    class RacingRepository extends InMemoryUserRepository {
        override save(): Promise<void> {
            return Promise.reject(new UniqueConstraintViolationError("duplicate key"));
        }
    }
    await assert.rejects(
        new RegisterUser(new RacingRepository(), fastPasswordHasher()).execute({
            email: EMAIL,
            password: PASSWORD,
            name: "Ana",
        }),
        EmailAlreadyRegisteredError,
    );
});

void test("otros fallos de save no se reinterpretan", async () => {
    class BrokenRepository extends InMemoryUserRepository {
        override save(): Promise<void> {
            return Promise.reject(new Error("disk full"));
        }
    }
    await assert.rejects(
        new RegisterUser(new BrokenRepository(), fastPasswordHasher()).execute({
            email: EMAIL,
            password: PASSWORD,
            name: "Ana",
        }),
        /disk full/,
    );
});

void test("el inicio de sesión correcto devuelve el usuario", async () => {
    const { repository, spy, user } = await registered();
    const result = await new LoginUser(repository, spy).execute({ email: EMAIL, password: PASSWORD });
    assert.equal(result.id, user.id);
});

async function failure(promise: Promise<unknown>): Promise<Error> {
    try {
        await promise;
    } catch (error) {
        assert.ok(error instanceof Error);
        return error;
    }
    throw new assert.AssertionError({ message: "expected the promise to reject" });
}

void test("contraseña errónea y usuario inexistente producen el mismo error", async () => {
    const { repository, spy } = await registered();
    const login = new LoginUser(repository, spy);
    const wrongPassword = await failure(login.execute({ email: EMAIL, password: "Wrong-pass1" }));
    const unknownUser = await failure(login.execute({ email: "nadie@example.test", password: PASSWORD }));
    for (const error of [wrongPassword, unknownUser]) {
        assert.ok(error instanceof InvalidCredentialsError);
        assert.equal(error.message, "invalid credentials");
        assert.equal(error.name, wrongPassword.name);
        assert.equal(error.cause, undefined);
    }
});

void test("verify se llama exactamente una vez en ambos caminos", async () => {
    const { repository, spy, user } = await registered();
    const login = new LoginUser(repository, spy);
    await failure(login.execute({ email: EMAIL, password: "Wrong-pass1" }));
    assert.equal(spy.calls.verify.length, 1);
    assert.equal(spy.calls.verify[0]?.storedHash, user.passwordHash);

    spy.calls.verify.length = 0;
    await failure(login.execute({ email: "nadie@example.test", password: PASSWORD }));
    assert.equal(spy.calls.verify.length, 1);
    const decoy = spy.calls.verify[0]?.storedHash ?? "";
    assert.notEqual(decoy, user.passwordHash);
    assert.equal(parseBcryptHash(decoy)?.cost, 4);
    assert.match(decoy, /^\$2b\$/);
});

void test("el señuelo se genera una sola vez entre varios inicios de sesión fallidos", async () => {
    const { repository, spy } = await registered();
    const login = new LoginUser(repository, spy);
    for (let attempt = 0; attempt < 4; attempt += 1) {
        await failure(login.execute({ email: `nadie${String(attempt)}@example.test`, password: PASSWORD }));
    }
    assert.equal(spy.calls.hash.length, 1);
    assert.equal(spy.calls.verify.length, 4);
    assert.equal(new Set(spy.calls.verify.map((call) => call.storedHash)).size, 1);
});

void test("un usuario con hash «!» o con el hash de otro usuario no inicia sesión", async () => {
    const { repository, spy } = await registered();
    const other = await new RegisterUser(repository, spy).execute({
        email: "otra@example.test",
        password: "Other-pass1",
        name: "Otra",
    });
    await repository.save(User.create({ id: "disabled", email: "off@example.test", passwordHash: "!", name: "Off" }));
    const login = new LoginUser(repository, spy);
    await assert.rejects(login.execute({ email: "off@example.test", password: PASSWORD }), InvalidCredentialsError);
    await assert.rejects(login.execute({ email: "off@example.test", password: "!" }), InvalidCredentialsError);
    await assert.rejects(login.execute({ email: EMAIL, password: "Other-pass1" }), InvalidCredentialsError);
    assert.equal((await login.execute({ email: other.email.toString(), password: "Other-pass1" })).id, other.id);
});

async function legacyUser(repository: InMemoryUserRepository) {
    const older = fastPasswordHasher({ cost: 5 });
    const user = User.create({
        id: "legacy",
        email: "legacy@example.test",
        passwordHash: await older.hash(PASSWORD),
        name: "Legacy",
        role: UserRole.HOUSEHOLD_ADMIN,
    });
    await repository.save(user);
    return user;
}

void test("un hash de otra configuración se reescribe en el login correcto conservando los datos", async () => {
    const repository = new InMemoryUserRepository();
    const hasher = fastPasswordHasher();
    const legacy = await legacyUser(repository);
    const result = await new LoginUser(repository, hasher).execute({
        email: "legacy@example.test",
        password: PASSWORD,
    });
    const stored = await repository.findById("legacy");
    assert.ok(stored);
    assert.equal(hasher.needsRehash(stored.passwordHash ?? ""), false);
    assert.notEqual(stored.passwordHash, legacy.passwordHash);
    assert.equal(await hasher.verify(PASSWORD, stored.passwordHash ?? ""), true);
    assert.equal(stored.id, legacy.id);
    assert.equal(stored.role, UserRole.HOUSEHOLD_ADMIN);
    assert.equal(stored.createdAt.getTime(), legacy.createdAt.getTime());
    assert.equal(result.passwordHash, stored.passwordHash);
});

void test("con contraseña incorrecta un hash obsoleto no se reescribe", async () => {
    const repository = new InMemoryUserRepository();
    const legacy = await legacyUser(repository);
    await failure(
        new LoginUser(repository, fastPasswordHasher()).execute({
            email: "legacy@example.test",
            password: "Wrong-pass1",
        }),
    );
    assert.equal((await repository.findById("legacy"))?.passwordHash, legacy.passwordHash);
});

void test("con el hash al día no hay ningún save", async () => {
    const { repository, spy } = await registered();
    let saves = 0;
    const original = repository.save.bind(repository);
    repository.save = (user) => {
        saves += 1;
        return original(user);
    };
    await new LoginUser(repository, spy).execute({ email: EMAIL, password: PASSWORD });
    assert.equal(saves, 0);
    assert.deepEqual(spy.calls.hash, []);
});

void test("un save que falla durante el rehash no invalida el inicio de sesión", async () => {
    const repository = new InMemoryUserRepository();
    const legacy = await legacyUser(repository);
    repository.save = () => Promise.reject(new Error("write failed"));
    const result = await new LoginUser(repository, fastPasswordHasher()).execute({
        email: "legacy@example.test",
        password: PASSWORD,
    });
    assert.equal(result.id, legacy.id);
});

void test("un hash que falla durante el rehash no invalida el inicio de sesión", async () => {
    const repository = new InMemoryUserRepository();
    const legacy = await legacyUser(repository);
    const real = fastPasswordHasher();
    const hasher = { ...real, hash: () => Promise.reject(new Error("hash failed")) };
    const result = await new LoginUser(repository, hasher).execute({
        email: "legacy@example.test",
        password: PASSWORD,
    });
    assert.equal(result.id, legacy.id);
    assert.equal((await repository.findById("legacy"))?.passwordHash, legacy.passwordHash);
});

void test("la contraseña no aparece en la consola ni en los errores de register y login", async () => {
    const repository = new InMemoryUserRepository();
    const hasher = fastPasswordHasher();
    const register = new RegisterUser(repository, hasher);
    const login = new LoginUser(repository, hasher);
    const operations = [
        () => register.execute({ email: EMAIL, password: PASSWORD, name: "Ana" }),
        () => register.execute({ email: EMAIL, password: PASSWORD, name: "Ana" }),
        () => login.execute({ email: EMAIL, password: PASSWORD }),
        () => login.execute({ email: EMAIL, password: `${PASSWORD}x` }),
        () => login.execute({ email: "nadie@example.test", password: PASSWORD }),
    ];
    const outcomes = [];
    for (const operation of operations) outcomes.push(await captureConsole(operation));
    for (const { output, result } of outcomes) {
        assert.ok(!output.includes(PASSWORD));
        if (result.status === "rejected") {
            assert.ok(!String(result.reason).includes(PASSWORD));
        }
    }
});
