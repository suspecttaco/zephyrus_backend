import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetCurrentUser } from "../src/application/use-cases/get-current-user.js";
import { UnauthenticatedError } from "../src/domain/errors.js";
import { UserRole } from "../src/domain/enums.js";
import { makeUser, StubUserRepository } from "./support/auth-support.js";

void test("GetCurrentUser devuelve el usuario del contexto y lo busca por ownerUserId", async () => {
    const repo = new StubUserRepository();
    const user = repo.add(makeUser({ role: UserRole.HOUSEHOLD_ADMIN }));
    const found = await new GetCurrentUser(repo).execute({ ownerUserId: user.id, role: UserRole.MEMBER });
    assert.equal(found, user);
    assert.deepEqual(repo.calls, [user.id]);
});

void test("GetCurrentUser lanza UnauthenticatedError con mensaje fijo si el usuario ya no existe", async () => {
    const repo = new StubUserRepository();
    await assert.rejects(
        new GetCurrentUser(repo).execute({ ownerUserId: randomUUID(), role: UserRole.MEMBER }),
        (error: unknown) => error instanceof UnauthenticatedError && error.message === "unauthenticated",
    );
});
