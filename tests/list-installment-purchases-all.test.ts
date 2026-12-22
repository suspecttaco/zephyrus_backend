import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { AccountType, UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import type { IAccountRepository } from "../src/domain/repositories/account-repository.js";
import type { IInstallmentPurchaseRepository } from "../src/domain/repositories/installment-purchase-repository.js";
import { counting, type Counted } from "./support/counting-repositories.js";
import { GLOBAL_ADMIN_ID, OWNER_ID, STRANGER_ID, ctx, installmentWorld } from "./support/installment-world.js";

const PAGE = { page: 1, limit: 100 } as const;

async function countedWorld() {
    let purchases: Counted<IInstallmentPurchaseRepository> | undefined;
    let accounts: Counted<IAccountRepository> | undefined;
    const world = await installmentWorld({
        purchases: (inner) => (purchases = counting(inner)).repo,
        accounts: (inner) => (accounts = counting(inner)).repo,
    });
    const reads = () => ({ purchases: { ...purchases?.calls }, accounts: { ...accounts?.calls } });
    async function card(userId: string, name: string, type = AccountType.CREDIT): Promise<Account> {
        const created = Account.create({
            id: randomUUID(),
            userId,
            name,
            type,
            creditLimitInCents: type === AccountType.CREDIT ? 1_000_000 : undefined,
            cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
        });
        await world.repos.accountRepository.save(created);
        return created;
    }
    return { world, reads, card };
}

void test("N83 R1, R5, R7: sin cuenta lista solo las compras de las tarjetas propias con su nombre, aunque haya debito y ajenas", async () => {
    const { world, card } = await countedWorld();
    const azul = await card(OWNER_ID, "BBVA Azul");
    const nu = await card(OWNER_ID, "Nu");
    await card(OWNER_ID, "Nomina", AccountType.DEBIT);
    const theirs = await card(STRANGER_ID, "Ajena");
    const a = await world.seedPurchase(azul.id);
    const b = await world.seedPurchase(nu.id);
    await world.seedPurchase(theirs.id);

    const page = await world.list(ctx(OWNER_ID), { query: PAGE });
    assert.equal(page.total, 2);
    assert.deepEqual(
        new Map(page.items.map((item) => [item.purchase.id, item.accountName])),
        new Map([
            [a.id, "BBVA Azul"],
            [b.id, "Nu"],
        ]),
    );
    const admin = await world.list(ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN), { query: PAGE });
    assert.deepEqual(admin, { items: [], total: 0 });
    const other = await world.list(ctx(STRANGER_ID), { query: PAGE });
    assert.deepEqual(
        other.items.map((item) => item.accountName),
        ["Ajena"],
    );
});

void test("N83 R8: con 0 tarjetas no consulta compras y con 1, 3 y 40 hace siempre una lectura de cuentas y una busqueda", async () => {
    const empty = await countedWorld();
    const page = await empty.world.list(ctx(OWNER_ID), { query: PAGE });
    assert.deepEqual(page, { items: [], total: 0 });
    assert.deepEqual(empty.reads(), { purchases: {}, accounts: { findByUser: 1 } });

    for (const cards of [1, 3, 40]) {
        const { world, reads, card } = await countedWorld();
        for (let index = 0; index < cards; index += 1) {
            await world.seedPurchase((await card(OWNER_ID, `Tarjeta ${String(index)}`)).id);
        }
        const listed = await world.list(ctx(OWNER_ID), { query: PAGE });
        assert.equal(listed.total, cards);
        assert.deepEqual(
            reads(),
            { purchases: { search: 1 }, accounts: { findByUser: 1 } },
            `${String(cards)} tarjetas`,
        );
    }
});

void test("N83 R5: renombrar una cuenta se refleja en la siguiente lectura", async () => {
    const { world, card } = await countedWorld();
    const account = await card(OWNER_ID, "Vieja");
    await world.seedPurchase(account.id);
    assert.equal((await world.list(ctx(OWNER_ID), { query: PAGE })).items[0].accountName, "Vieja");
    await world.repos.accountRepository.save(account.update({ name: "Nueva" }));
    assert.equal((await world.list(ctx(OWNER_ID), { query: PAGE })).items[0].accountName, "Nueva");
});

void test("N83 R6, R7: con cuenta conserva el nombre, la cuenta propia no credito da pagina vacia y lo ajeno es NotFoundError", async () => {
    const { world, card } = await countedWorld();
    const mine = await card(OWNER_ID, "Mi tarjeta");
    const debit = await card(OWNER_ID, "Nomina", AccountType.DEBIT);
    const foreign = await card(STRANGER_ID, "Ajena");
    const purchase = await world.seedPurchase(mine.id);
    const scoped = await world.list(ctx(OWNER_ID), { accountId: mine.id, query: PAGE });
    assert.deepEqual(
        scoped.items.map((item) => [item.purchase.id, item.accountName]),
        [[purchase.id, "Mi tarjeta"]],
    );
    assert.deepEqual(await world.list(ctx(OWNER_ID), { accountId: debit.id, query: PAGE }), { items: [], total: 0 });
    for (const accountId of [foreign.id, randomUUID(), "no-es-uuid"]) {
        await assert.rejects(world.list(ctx(OWNER_ID), { accountId, query: PAGE }), NotFoundError);
    }
    await assert.rejects(
        world.list(ctx(GLOBAL_ADMIN_ID, UserRole.HOUSEHOLD_ADMIN), { accountId: mine.id, query: PAGE }),
        NotFoundError,
    );
});

void test("N83 R2, R3: la vista global pagina sobre el conjunto filtrado y ordenado y aplica activa antes de paginar", async () => {
    const { world, card } = await countedWorld();
    const first = await card(OWNER_ID, "A");
    const second = await card(OWNER_ID, "B");
    const made = [];
    for (let index = 0; index < 5; index += 1) {
        made.push(await world.seedPurchase((index % 2 === 0 ? first : second).id));
    }
    await world.cancel(ctx(OWNER_ID), made[1].id);
    const walked: string[] = [];
    for (const page of [1, 2, 3]) {
        const result = await world.list(ctx(OWNER_ID), { active: true, query: { page, limit: 2 } });
        assert.equal(result.total, 4);
        walked.push(...result.items.map((item) => item.purchase.id));
    }
    assert.equal(new Set(walked).size, 4);
    assert.ok(!walked.includes(made[1].id));
    const finished = await world.list(ctx(OWNER_ID), { active: false, query: PAGE });
    assert.deepEqual(
        finished.items.map((item) => item.purchase.id),
        [made[1].id],
    );
});
