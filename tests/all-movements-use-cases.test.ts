import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ListAllMovements } from "../src/application/use-cases/list-all-movements.js";
import { NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "./helpers.js";
import { counting } from "./support/counting-repositories.js";
import { demoContext } from "./support/demo-context.js";
import { seedDebit, seedMovement } from "./support/statement-cycle-world.js";

const OWNER = demoContext().ownerUserId;
const QUERY = { page: 1, limit: 50 };

async function setup(accountCount: number) {
    const repos = createMemoryRepositories();
    const accounts = [];
    for (let index = 0; index < accountCount; index += 1) {
        const account = await seedDebit(repos, OWNER, `Cuenta ${String(index)}`);
        await seedMovement(repos, { accountId: account.id, date: "2026-12-01T18:00:00.000Z" });
        accounts.push(account);
    }
    const accountSpy = counting(repos.accountRepository);
    const movementSpy = counting(repos.movementRepository);
    return {
        repos,
        accounts,
        accountSpy,
        movementSpy,
        useCase: new ListAllMovements(movementSpy.repo, accountSpy.repo),
    };
}

for (const count of [1, 50]) {
    void test(`R14: con ${String(count)} cuentas hace una lectura de cuentas y una de movimientos, sin escrituras`, async () => {
        const { useCase, accountSpy, movementSpy } = await setup(count);
        const { page, accountNames } = await useCase.execute({ context: demoContext(), query: QUERY });
        assert.equal(page.total, count);
        assert.equal(accountNames.size, count);
        assert.deepEqual(accountSpy.calls, { findByUser: 1 });
        assert.deepEqual(movementSpy.calls, { searchByAccounts: 1 });
    });
}

void test("R1: sin accountIds el alcance son todas las cuentas propias y con accountIds solo esas", async () => {
    const { useCase, accounts, repos } = await setup(3);
    const stranger = await seedDebit(repos, randomUUID(), "Ajena");
    await seedMovement(repos, { accountId: stranger.id, date: "2026-12-01T18:00:00.000Z" });
    const all = await useCase.execute({ context: demoContext(), query: QUERY });
    assert.deepEqual(
        all.page.items.map((movement) => movement.accountId).sort(),
        accounts.map((account) => account.id).sort(),
    );
    const one = await useCase.execute({ context: demoContext(), accountIds: [accounts[1].id], query: QUERY });
    assert.deepEqual(
        one.page.items.map((movement) => movement.accountId),
        [accounts[1].id],
    );
});

void test("R6: un id ajeno, inexistente o mal formado lanza el mismo NotFoundError antes de leer movimientos", async () => {
    const { useCase, accounts, repos, movementSpy } = await setup(2);
    const stranger = await seedDebit(repos, randomUUID(), "Ajena");
    const errors: string[] = [];
    for (const bad of [stranger.id, randomUUID(), "no-es-un-uuid"]) {
        await assert.rejects(
            useCase.execute({ context: demoContext(), accountIds: [accounts[0].id, bad], query: QUERY }),
            (error: unknown) => {
                assert.ok(error instanceof NotFoundError);
                errors.push(error.message);
                return true;
            },
        );
    }
    assert.deepEqual(errors, ["account not found", "account not found", "account not found"]);
    assert.deepEqual(movementSpy.calls, {});
});

void test("R16: el caso de uso no escribe ni borra en ningun repositorio", async () => {
    const { useCase, accountSpy, movementSpy } = await setup(2);
    await useCase.execute({ context: demoContext(), query: QUERY });
    for (const spy of [accountSpy, movementSpy]) {
        assert.equal(spy.calls.save, undefined);
        assert.equal(spy.calls.delete, undefined);
    }
});

void test("R1: un usuario sin cuentas recibe una pagina vacia", async () => {
    const repos = createMemoryRepositories();
    const useCase = new ListAllMovements(repos.movementRepository, repos.accountRepository);
    const { page } = await useCase.execute({ context: demoContext(), query: QUERY });
    assert.deepEqual(page, { items: [], total: 0 });
});
