import { test } from "node:test";
import assert from "node:assert/strict";
import { MovementType } from "../src/domain/enums.js";
import { PersistenceError } from "../src/domain/errors.js";
import { toSafeInteger } from "../src/infrastructure/postgres/safe-integer.js";
import { createMemoryRepositories } from "./helpers.js";
import { seedDebit, seedMovement } from "./support/statement-cycle-world.js";

void test("R10: toSafeInteger convierte el texto de bigint, el cero y el máximo seguro", () => {
    assert.equal(toSafeInteger("0"), 0);
    assert.equal(toSafeInteger(null), 0);
    assert.equal(toSafeInteger(undefined), 0);
    assert.equal(toSafeInteger("123456"), 123_456);
    assert.equal(toSafeInteger(String(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
    assert.equal(toSafeInteger(42), 42);
});

void test("R10: un excedente o un texto no numérico lanza un error de persistencia sin datos", () => {
    for (const raw of ["9007199254740992", "9007199254740993", "99999999999999999999", "abc", "1.5", "NaN"]) {
        assert.throws(
            () => toSafeInteger(raw),
            (error: unknown) => {
                assert.ok(error instanceof PersistenceError, raw);
                assert.ok(!error.message.includes(raw));
                return true;
            },
            raw,
        );
    }
});

void test("R10: el repositorio en memoria falla igual si la suma excede el máximo seguro", async () => {
    const repos = createMemoryRepositories();
    const account = await seedDebit(repos, "usuario", "Cuenta");
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2);
    await seedMovement(repos, {
        accountId: account.id,
        type: MovementType.INCOME,
        cents: half,
        date: "2026-12-01T18:00:00.000Z",
    });
    const fits = await repos.movementRepository.totals([account.id], {});
    assert.equal(fits.incomeInCents, half);
    await seedMovement(repos, {
        accountId: account.id,
        type: MovementType.INCOME,
        cents: half,
        date: "2026-12-02T18:00:00.000Z",
    });
    await seedMovement(repos, {
        accountId: account.id,
        type: MovementType.INCOME,
        cents: 5,
        date: "2026-12-03T18:00:00.000Z",
    });
    await assert.rejects(repos.movementRepository.totals([account.id], {}), PersistenceError);
});
