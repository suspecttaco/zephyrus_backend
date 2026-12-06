import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RegisterCardPayment } from "../src/application/use-cases/register-card-payment.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { MovementType } from "../src/domain/enums.js";
import { BusinessConflictError, NegativeBalanceError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "./helpers.js";
import { balanceOf, seedCard, seedDebit } from "./support/card-payment-support.js";

const owner = randomUUID();
const context = { ownerUserId: owner };

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    return {
        repos,
        pay: new RegisterCardPayment(repos.movementRepository, repos.accountRepository, repos.unitOfWork),
        register: new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork),
    };
}

void test("R10: pagos simultaneos que suman mas que la deuda aplican solo los que caben", async () => {
    const { repos, pay } = world();
    const card = await seedCard(repos, owner, { debtInCents: 10_000 });
    const source = await seedDebit(repos, owner, 100_000);
    const results = await Promise.allSettled(
        Array.from({ length: 6 }, () =>
            pay.execute({ cardAccountId: card.id, sourceAccountId: source.id, amountInCents: 3_000, context }),
        ),
    );
    const applied = results.filter((result) => result.status === "fulfilled").length;
    assert.equal(applied, 3);
    for (const result of results) {
        if (result.status === "rejected") assert.ok(result.reason instanceof BusinessConflictError);
    }
    assert.equal(await balanceOf(repos, card.id), 1_000);
    assert.equal(await balanceOf(repos, source.id), 100_000 - 9_000);
});

void test("R10: pagos simultaneos desde un origen que no alcanza nunca lo dejan negativo", async () => {
    const { repos, pay } = world();
    const card = await seedCard(repos, owner, { debtInCents: 50_000 });
    const source = await seedDebit(repos, owner, 7_000);
    const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
            pay.execute({ cardAccountId: card.id, sourceAccountId: source.id, amountInCents: 3_000, context }),
        ),
    );
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
    for (const result of results) {
        if (result.status === "rejected") assert.ok(result.reason instanceof NegativeBalanceError);
    }
    assert.equal(await balanceOf(repos, source.id), 1_000);
    assert.equal(await balanceOf(repos, card.id), 44_000);
});

void test("R10: pagos cruzados desde un origen a dos tarjetas junto a gasto y transferencia ordinaria no se interbloquean y conservan el dinero", async () => {
    const { repos, pay, register } = world();
    const first = await seedCard(repos, owner, { debtInCents: 5_000, name: "A" });
    const second = await seedCard(repos, owner, { debtInCents: 5_000, name: "B" });
    const origin = await seedDebit(repos, owner, 100_000);
    const payment = (cardAccountId: string) =>
        pay.execute({ cardAccountId, sourceAccountId: origin.id, amountInCents: 1_000, context });
    await Promise.all([
        payment(first.id),
        payment(second.id),
        payment(first.id),
        payment(second.id),
        register.execute({
            accountId: first.id,
            type: MovementType.EXPENSE,
            amountInCents: 500,
            description: "gasto",
            context,
        }),
        register.execute({
            accountId: origin.id,
            type: MovementType.TRANSFER,
            amountInCents: 700,
            description: "ordinaria",
            destinationAccountId: second.id,
            context,
        }),
    ]);
    assert.equal(await balanceOf(repos, first.id), 5_000 + 500 - 2_000);
    assert.equal(await balanceOf(repos, second.id), 5_000 - 2_000 - 700);
    assert.equal(await balanceOf(repos, origin.id), 100_000 - 4_000 - 700);
});
