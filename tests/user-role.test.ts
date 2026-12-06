import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { Email } from "../src/domain/value-objects/email.js";
import { RegisterUser } from "../src/application/use-cases/register-user.js";
import { userSchema } from "../src/infrastructure/postgres/schemas/index.js";
import { InMemoryUserRepository } from "../src/infrastructure/memory/in-memory-user-repository.js";
import { fastPasswordHasher } from "./support/hasher-support.js";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseBody } from "../src/presentation/request-validation.js";
import { registerSchema } from "../src/presentation/schemas/auth-schemas.js";

const baseProps = { id: "u1", passwordHash: "hash", name: "Nombre" };

void test("UserRole tiene exactamente los tres roles del plan y en orden", () => {
    assert.deepEqual(Object.values(UserRole), ["HOUSEHOLD_ADMIN", "MEMBER", "READER"]);
});

void test("User.create sin rol es MEMBER y con un rol explícito lo conserva", () => {
    assert.equal(User.create({ ...baseProps, email: "a@b.co" }).role, UserRole.MEMBER);
    assert.equal(
        User.create({ ...baseProps, email: "a@b.co", role: UserRole.HOUSEHOLD_ADMIN }).role,
        UserRole.HOUSEHOLD_ADMIN,
    );
});

void test("User.restore sin rol es MEMBER y con un rol explícito lo conserva", () => {
    const restoreProps = { ...baseProps, email: Email.create("a@b.co"), createdAt: new Date(0) };
    assert.equal(User.restore(restoreProps).role, UserRole.MEMBER);
    assert.equal(User.restore({ ...restoreProps, role: UserRole.HOUSEHOLD_ADMIN }).role, UserRole.HOUSEHOLD_ADMIN);
});

void test("RegisterUser siempre crea un usuario MEMBER", async () => {
    const user = await new RegisterUser(new InMemoryUserRepository(), fastPasswordHasher()).execute({
        email: "new@example.test",
        password: "abcdefg1",
        name: "New",
    });
    assert.equal(user.role, UserRole.MEMBER);
});

void test("registerSchema rechaza una clave role", () => {
    assert.throws(
        () =>
            parseBody(registerSchema, {
                email: "a@example.test",
                password: "abcdefg1",
                name: "A",
                role: "HOUSEHOLD_ADMIN",
            }),
        RequestValidationError,
    );
});

void test("el repositorio en memoria conserva el rol guardado", async () => {
    const repository = new InMemoryUserRepository();
    await repository.save(User.create({ ...baseProps, email: "admin@example.test", role: UserRole.HOUSEHOLD_ADMIN }));
    assert.equal((await repository.findById("u1"))?.role, UserRole.HOUSEHOLD_ADMIN);
});

void test("userSchema declara role con default MEMBER y ck_users_role derivado del enum", () => {
    const options = userSchema.options;
    const column = (options.columns as Record<string, { type: string; default?: string; nullable?: boolean }>).role;
    assert.equal(column.type, "text");
    assert.equal(column.default, "MEMBER");
    assert.equal(column.nullable ?? false, false);
    const check = options.checks?.find((candidate) => candidate.name === "ck_users_role");
    assert.equal(check?.expression, `"role" IN ('HOUSEHOLD_ADMIN', 'MEMBER', 'READER')`);
});
