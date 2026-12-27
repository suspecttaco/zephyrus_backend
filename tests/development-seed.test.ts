import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEMO_FIXTURE_USER_ID } from "../src/application/request-context.js";
import { demoContext } from "./support/demo-context.js";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../src/domain/errors.js";
import { LoginUser } from "../src/application/use-cases/login-user.js";
import type { PasswordHasher } from "../src/application/password-hasher.js";
import { ConfigError } from "../src/infrastructure/persistence-config.js";
import { Email } from "../src/domain/value-objects/email.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import {
    DEMO_ADMIN_USER_ID,
    SeedNotAllowedError,
    assertSeedAllowed,
    loadSeedConfig,
    seedDevelopmentData,
} from "../src/infrastructure/seed/development-seed.js";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody } from "../src/presentation/request-validation.js";
import { registerSchema } from "../src/presentation/schemas/auth-schemas.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";
import { fastPasswordHasher, spyHasher } from "./support/hasher-support.js";

const PASSWORD = "dev-only-Passw0rd";
const hasher = fastPasswordHasher();

function seedTarget(repos: ReturnType<typeof createMemoryRepositories>, passwordHasher: PasswordHasher = hasher) {
    return { ...repos, passwordHasher, password: PASSWORD };
}

async function seeded() {
    const repos = createMemoryRepositories();
    await seedDevelopmentData(seedTarget(repos));
    return repos;
}

void test("el seed deja el usuario demo y el administrador con el estado canónico", async () => {
    const { userRepository } = await seeded();
    const demo = await userRepository.findById(DEMO_FIXTURE_USER_ID);
    assert.ok(demo);
    assert.equal(demo.email.toString(), "demo@zephyrus.test");
    assert.equal(demo.name, "Demo User");
    assert.equal(demo.role, UserRole.MEMBER);
    assert.match(demo.passwordHash ?? "", /^\$2b\$/);
    assert.ok(demo.createdAt instanceof Date);
    const admin = await userRepository.findById("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    assert.ok(admin);
    assert.equal(admin.email.toString(), "admin@zephyrus.test");
    assert.equal(admin.name, "Demo Admin");
    assert.equal(admin.role, UserRole.HOUSEHOLD_ADMIN);
    assert.match(admin.passwordHash ?? "", /^\$2b\$/);
});

void test("R27: el seed deja verificados a demo y administrador y al repetirlo conserva la fecha", async () => {
    const repos = await seeded();
    const read = async () =>
        Promise.all(
            [DEMO_FIXTURE_USER_ID, DEMO_ADMIN_USER_ID].map(
                async (id) => (await repos.userRepository.findById(id))?.emailVerifiedAt,
            ),
        );
    const first = await read();
    assert.ok(first.every((at) => at instanceof Date));
    await seedDevelopmentData(seedTarget(repos));
    assert.deepEqual(await read(), first);
});

void test("N81 R15: el seed deja al administrador en America/Mazatlan y a los demas en la zona por defecto, sin pisar un cambio posterior", async () => {
    const repos = await seeded();
    const read = async (id: string) => (await repos.userPreferencesRepository.findByUser(id)).effective().timeZone;
    assert.equal(await read(DEMO_ADMIN_USER_ID), "America/Mazatlan");
    assert.equal(await read(DEMO_FIXTURE_USER_ID), "America/Mexico_City");
    const changed = (await repos.userPreferencesRepository.findByUser(DEMO_ADMIN_USER_ID)).apply(
        { timeZone: "UTC" },
        new Date(),
    ).preferences;
    await repos.userPreferencesRepository.save(changed);
    await seedDevelopmentData(seedTarget(repos));
    assert.equal(await read(DEMO_ADMIN_USER_ID), "UTC");
});

void test("el seed devuelve los usuarios sembrados", async () => {
    const result = await seedDevelopmentData(seedTarget(createMemoryRepositories()));
    assert.deepEqual(result.users, [
        { id: DEMO_FIXTURE_USER_ID, email: "demo@zephyrus.test", role: UserRole.MEMBER },
        { id: DEMO_ADMIN_USER_ID, email: "admin@zephyrus.test", role: UserRole.HOUSEHOLD_ADMIN },
    ]);
});

void test("sembrar dos veces deja las mismas filas y el mismo createdAt", async () => {
    const repos = await seeded();
    const createdAt = async (id: string): Promise<number | undefined> =>
        (await repos.userRepository.findById(id))?.createdAt.getTime();
    const before = [await createdAt(DEMO_FIXTURE_USER_ID), await createdAt(DEMO_ADMIN_USER_ID)];
    await seedDevelopmentData(seedTarget(repos));
    assert.deepEqual([await createdAt(DEMO_FIXTURE_USER_ID), await createdAt(DEMO_ADMIN_USER_ID)], before);
    assert.ok(before.every((value) => value !== undefined));
});

void test("volver a sembrar restaura el nombre y el rol alterados conservando createdAt", async () => {
    const repos = await seeded();
    const demo = await repos.userRepository.findById(DEMO_FIXTURE_USER_ID);
    assert.ok(demo);
    await repos.userRepository.save(
        User.restore({
            id: demo.id,
            email: demo.email,
            passwordHash: "other",
            name: "Changed",
            role: UserRole.HOUSEHOLD_ADMIN,
            createdAt: demo.createdAt,
        }),
    );
    await seedDevelopmentData(seedTarget(repos));
    const restored = await repos.userRepository.findById(DEMO_FIXTURE_USER_ID);
    assert.ok(restored);
    assert.equal(restored.name, "Demo User");
    assert.equal(restored.role, UserRole.MEMBER);
    assert.notEqual(restored.passwordHash, "other");
    assert.equal(await hasher.verify(PASSWORD, restored.passwordHash ?? ""), true);
    assert.equal(restored.createdAt.getTime(), demo.createdAt.getTime());
});

void test("un correo canónico en manos de otro id falla y no deja al usuario demo a medias", async () => {
    const repos = createMemoryRepositories();
    await repos.userRepository.save(
        User.create({
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            email: "admin@zephyrus.test",
            passwordHash: "x",
            name: "Squatter",
        }),
    );
    await assert.rejects(seedDevelopmentData(seedTarget(repos)), UniqueConstraintViolationError);
    assert.equal(await repos.userRepository.findById(DEMO_FIXTURE_USER_ID), null);
    assert.equal(await repos.userRepository.findById(DEMO_ADMIN_USER_ID), null);
});

void test("el seed no toca a otros usuarios", async () => {
    const repos = createMemoryRepositories();
    await seedFixtures(repos);
    await seedDevelopmentData(seedTarget(repos));
    assert.equal((await repos.userRepository.findById(OTHER_USER_ID))?.email.toString(), "other@example.test");
});

void test("assertSeedAllowed rechaza production en cualquier capitalización y con espacios", () => {
    for (const value of ["production", "PRODUCTION", " Production "]) {
        assert.throws(
            () => {
                assertSeedAllowed({ NODE_ENV: value });
            },
            SeedNotAllowedError,
            value,
        );
    }
    for (const env of [{ NODE_ENV: "development" }, { NODE_ENV: "test" }, { NODE_ENV: "" }, {}]) {
        assert.doesNotThrow(() => {
            assertSeedAllowed(env);
        });
    }
});

void test("el marcador «!» no lo acepta registerSchema", () => {
    assert.throws(
        () => parseBody(registerSchema, { email: "a@example.test", password: "!", name: "A" }),
        RequestValidationError,
    );
});

void test("el UUID demo es el de demoContext, el de las fixtures y el sembrado", async () => {
    const { userRepository } = await seeded();
    assert.equal(demoContext().ownerUserId, DEMO_FIXTURE_USER_ID);
    assert.equal(DEMO_USER_ID, DEMO_FIXTURE_USER_ID);
    assert.ok(await userRepository.findById(demoContext().ownerUserId));
});

void test("los correos e ids del seed no coinciden con los de seedFixtures", async () => {
    const fixtures = createMemoryRepositories();
    await seedFixtures(fixtures);
    const seed = await seeded();
    assert.equal(await fixtures.userRepository.findByEmail("demo@zephyrus.test"), null);
    assert.equal(await seed.userRepository.findByEmail("demo@example.test"), null);
    assert.equal(await seed.userRepository.findById(OTHER_USER_ID), null);
    assert.notEqual(DEMO_ADMIN_USER_ID, OTHER_USER_ID);
    assert.ok(Email.create("demo@zephyrus.test").toString().endsWith(".test"));
});

void test("el archivo del seed no contiene el marcador ni contraseñas literales", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src/infrastructure/seed/development-seed.ts"), "utf8");
    assert.doesNotMatch(source, /UNUSABLE_PASSWORD_HASH/);
    assert.doesNotMatch(source, /password\w*\s*[:=]\s*["'`]/i);
    assert.doesNotMatch(source, /SEED_DEMO_PASSWORD\s*(\?\?|\|\|)/);
});

void test("ambos usuarios tienen hashes bcrypt distintos que verify acepta", async () => {
    const { userRepository } = await seeded();
    const demo = await userRepository.findById(DEMO_FIXTURE_USER_ID);
    const admin = await userRepository.findById(DEMO_ADMIN_USER_ID);
    assert.ok(demo && admin);
    assert.notEqual(demo.passwordHash, admin.passwordHash);
    for (const user of [demo, admin]) {
        assert.equal(await hasher.verify(PASSWORD, user.passwordHash ?? ""), true);
        assert.equal(hasher.needsRehash(user.passwordHash ?? ""), false);
    }
});

void test("LoginUser inicia sesión con los usuarios sembrados", async () => {
    const { userRepository } = await seeded();
    const login = new LoginUser(userRepository, hasher);
    assert.equal((await login.execute({ email: "demo@zephyrus.test", password: PASSWORD })).id, DEMO_FIXTURE_USER_ID);
    assert.equal(
        (await login.execute({ email: "admin@zephyrus.test", password: PASSWORD })).role,
        UserRole.HOUSEHOLD_ADMIN,
    );
});

void test("sembrar dos veces conserva el hash y no calcula ninguno nuevo", async () => {
    const repos = await seeded();
    const before = [
        await repos.userRepository.findById(DEMO_FIXTURE_USER_ID),
        await repos.userRepository.findById(DEMO_ADMIN_USER_ID),
    ];
    const spy = spyHasher(hasher);
    await seedDevelopmentData(seedTarget(repos, spy));
    assert.deepEqual(spy.calls.hash, []);
    const after = [
        await repos.userRepository.findById(DEMO_FIXTURE_USER_ID),
        await repos.userRepository.findById(DEMO_ADMIN_USER_ID),
    ];
    assert.deepEqual(
        after.map((user) => [user?.passwordHash, user?.createdAt.getTime()]),
        before.map((user) => [user?.passwordHash, user?.createdAt.getTime()]),
    );
});

async function reconcileFrom(passwordHash: string) {
    const repos = await seeded();
    const demo = await repos.userRepository.findById(DEMO_FIXTURE_USER_ID);
    assert.ok(demo);
    await repos.userRepository.save(demo.withPasswordHash(passwordHash));
    await seedDevelopmentData(seedTarget(repos));
    const restored = await repos.userRepository.findById(DEMO_FIXTURE_USER_ID);
    assert.ok(restored);
    assert.notEqual(restored.passwordHash, passwordHash);
    assert.equal(await hasher.verify(PASSWORD, restored.passwordHash ?? ""), true);
    assert.equal(hasher.needsRehash(restored.passwordHash ?? ""), false);
    assert.equal(restored.createdAt.getTime(), demo.createdAt.getTime());
}

void test("el seed reconcilia el marcador «!» heredado de la migración anterior", async () => {
    await reconcileFrom("!");
});

void test("el seed reconcilia un hash de otra contraseña", async () => {
    await reconcileFrom(await hasher.hash("Another-pass1"));
});

void test("el seed reconcilia un hash con costes obsoletos", async () => {
    await reconcileFrom(await fastPasswordHasher({ cost: 5 }).hash(PASSWORD));
});

void test("loadSeedConfig exige SEED_DEMO_PASSWORD con un mensaje fijo", () => {
    for (const env of [{}, { SEED_DEMO_PASSWORD: "" }]) {
        assert.throws(
            () => loadSeedConfig(env),
            (error: unknown) => {
                assert.ok(error instanceof ConfigError);
                assert.equal(error.message, "SEED_DEMO_PASSWORD is required to seed the database");
                return true;
            },
        );
    }
    assert.deepEqual(loadSeedConfig({ SEED_DEMO_PASSWORD: PASSWORD }), { password: PASSWORD });
});

void test("loadSeedConfig rechaza más de 72 bytes sin imprimir la contraseña", () => {
    const oversized = "SECRETSENTINEL1".repeat(80);
    assert.throws(
        () => loadSeedConfig({ SEED_DEMO_PASSWORD: oversized }),
        (error: unknown) => {
            assert.ok(error instanceof ConfigError);
            assert.ok(error.message.includes("SEED_DEMO_PASSWORD"));
            assert.ok(!error.message.includes("SECRETSENTINEL"));
            return true;
        },
    );
});

void test("assertSeedAllowed rechaza production antes de que se lea SEED_DEMO_PASSWORD", () => {
    assert.throws(() => {
        assertSeedAllowed({ NODE_ENV: "production" });
    }, SeedNotAllowedError);
});

void test("la contraseña de .env.example no está vacía y cumple la política de contraseñas", () => {
    const example = readFileSync(join(import.meta.dirname, "..", ".env.example"), "utf8");
    const match = /^SEED_DEMO_PASSWORD=(.+)$/m.exec(example);
    assert.ok(match?.[1]);
    const password = match[1];
    assert.doesNotThrow(() => parseBody(registerSchema, { email: "a@example.test", password, name: "A" }));
});
