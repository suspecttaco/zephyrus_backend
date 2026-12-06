import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ListCardPayments } from "../src/application/use-cases/list-card-payments.js";
import { RegisterCardPayment } from "../src/application/use-cases/register-card-payment.js";
import { RegisterMovement } from "../src/application/use-cases/register-movement.js";
import { MovementType } from "../src/domain/enums.js";
import { BusinessConflictError, NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "./helpers.js";
import { seedCard, seedDebit } from "./support/card-payment-support.js";

const owner = randomUUID();
const context = { ownerUserId: owner };

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    return {
        repos,
        pay: new RegisterCardPayment(repos.movementRepository, repos.accountRepository, repos.unitOfWork),
        list: new ListCardPayments(repos.movementRepository, repos.accountRepository),
        register: new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork),
    };
}

void test("R7: lista pagos propios con orden estable y excluye lo ajeno a la tarjeta", async () => {
    const { repos, pay, list, register } = world();
    const card = await seedCard(repos, owner, { debtInCents: 100_000 });
    const otherCard = await seedCard(repos, owner, { debtInCents: 100_000, name: "Otra" });
    const debit = await seedDebit(repos, owner, 100_000);
    const date = (day: number) => new Date(Date.UTC(2026, 10, day));
    const ids: string[] = [];
    for (const [amount, day] of [
        [100, 1],
        [300, 1],
        [200, 5],
    ]) {
        const { movement } = await pay.execute({
            cardAccountId: card.id,
            sourceAccountId: debit.id,
            amountInCents: amount,
            date: date(day),
            context,
        });
        ids.push(movement.id);
    }
    await pay.execute({ cardAccountId: otherCard.id, sourceAccountId: debit.id, amountInCents: 50, context });
    await register.execute({
        accountId: card.id,
        type: MovementType.EXPENSE,
        amountInCents: 10,
        description: "gasto",
        context,
    });

    const page = await list.execute({ accountId: card.id, context, query: { page: 1, limit: 10 } });
    assert.equal(page.total, 3);
    assert.deepEqual(
        page.items.map((movement) => movement.id),
        [ids[2], ids[1], ids[0]],
    );
    const asc = await list.execute({ accountId: card.id, context, query: { page: 1, limit: 2, order: "asc" } });
    assert.deepEqual(
        asc.items.map((movement) => movement.id),
        [ids[0], ids[1]],
    );
    const ranged = await list.execute({
        accountId: card.id,
        context,
        query: { page: 1, limit: 10, from: date(1), to: date(5) },
    });
    assert.equal(ranged.total, 2);
    const empty = await list.execute({ accountId: otherCard.id, context, query: { page: 3, limit: 10 } });
    assert.deepEqual(empty, { items: [], total: 1 });
});

void test("R7: tarjeta ajena o inexistente 404 y cuenta no CREDIT 409", async () => {
    const { repos, list } = world();
    const stranger = await seedCard(repos, randomUUID());
    const debit = await seedDebit(repos, owner);
    const query = { page: 1, limit: 10 };
    await assert.rejects(() => list.execute({ accountId: stranger.id, context, query }), NotFoundError);
    await assert.rejects(() => list.execute({ accountId: randomUUID(), context, query }), NotFoundError);
    await assert.rejects(() => list.execute({ accountId: debit.id, context, query }), BusinessConflictError);
});
