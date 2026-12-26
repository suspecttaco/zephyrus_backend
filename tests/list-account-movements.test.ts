import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ListAccountMovements } from "../src/application/use-cases/list-account-movements.js";
import { NotFoundError } from "../src/domain/errors.js";
import { AccountType, MovementType } from "../src/domain/enums.js";
import { Movement } from "../src/domain/entities/movement.js";
import type { IMovementRepository, MovementSearchQuery } from "../src/domain/repositories/movement-repository.js";
import { createMemoryRepositories, seedAccount } from "./helpers.js";
import { demoContext } from "./support/demo-context.js";

function recordingRepository(inner: IMovementRepository): { repository: IMovementRepository; calls: unknown[][] } {
    const calls: unknown[][] = [];
    const repository: IMovementRepository = {
        findById: (id) => inner.findById(id),
        findByAccount: (id) => inner.findByAccount(id),
        search: (id, query) => {
            calls.push([id, query]);
            return inner.search(id, query);
        },
        searchByAccounts: (ids, byAccounts) => inner.searchByAccounts(ids, byAccounts),
        totals: (ids, filter) => inner.totals(ids, filter),
        findByAccountsInBand: (ids, from, to, limit) => inner.findByAccountsInBand(ids, from, to, limit),
        searchIncomingTransfers: (id, incoming) => inner.searchIncomingTransfers(id, incoming),
        findIdsByCollectionIds: (ids) => inner.findIdsByCollectionIds(ids),
        findByRecurringPayment: (id) => inner.findByRecurringPayment(id),
        findByInstallmentPurchase: (id) => inner.findByInstallmentPurchase(id),
        save: (movement) => inner.save(movement),
        deleteByAccounts: (ids, scope) => inner.deleteByAccounts(ids, scope),
        delete: (id) => inner.delete(id),
    };
    return { repository, calls };
}

const query: MovementSearchQuery = { page: 2, limit: 1, sortBy: "amountInCents", order: "asc" };

void test("pasa la consulta al puerto con el id de la cuenta propia y devuelve su página", async () => {
    const repos = createMemoryRepositories();
    const account = await seedAccount(repos, { name: "Propia", type: AccountType.CASH });
    for (const amountInCents of [30, 10, 20]) {
        await repos.movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId: account.id,
                type: MovementType.INCOME,
                amountInCents,
                description: "m",
            }),
        );
    }
    const { repository, calls } = recordingRepository(repos.movementRepository);
    const useCase = new ListAccountMovements(repository, repos.accountRepository);

    const { page, totals } = await useCase.execute({ accountId: account.id, context: demoContext(), query });

    assert.deepEqual(calls, [[account.id, query]]);
    assert.equal(totals, undefined);
    assert.equal(page.total, 3);
    assert.deepEqual(
        page.items.map((movement) => movement.amount.amountInCents),
        [20],
    );
});

void test("una cuenta ajena o inexistente lanza el mismo NotFoundError sin consultar movimientos", async () => {
    const repos = createMemoryRepositories();
    const foreign = await seedAccount(repos, { userId: "otro-usuario", name: "Ajena", type: AccountType.CASH });
    const { repository, calls } = recordingRepository(repos.movementRepository);
    const useCase = new ListAccountMovements(repository, repos.accountRepository);

    const failures: unknown[] = [];
    for (const accountId of [foreign.id, "00000000-0000-4000-8000-000000000000"]) {
        await useCase.execute({ accountId, context: demoContext(), query }).catch((error: unknown) => {
            failures.push(error);
        });
    }

    assert.equal(failures.length, 2);
    assert.ok(failures.every((error) => error instanceof NotFoundError));
    assert.equal(failures[0].message, failures[1].message);
    assert.deepEqual(calls, []);
});
