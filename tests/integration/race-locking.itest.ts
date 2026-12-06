import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { RegisterMovement } from "../../src/application/use-cases/register-movement.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

const BLOCK_TIMEOUT_MS = 5000;

let dataSource: DataSource;
let repos: ReturnType<typeof createPostgresRepositories>;
let retries = 0;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

beforeEach(async () => {
    await resetTables(dataSource);
    retries = 0;
    repos = createPostgresRepositories(dataSource, {
        unitOfWork: {
            sleep: () => {
                retries += 1;
                return Promise.resolve();
            },
        },
    });
    await seedFixtures(repos);
});

const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
        setTimeout(resolve, ms);
    });

interface Waiting {
    query: string;
}

// Espera una condicion observable en el servidor: sesiones bloqueadas por un candado de fila, no un tiempo fijo.
async function waitForBlocked(sessions: number): Promise<Waiting[]> {
    const deadline = Date.now() + BLOCK_TIMEOUT_MS;
    for (;;) {
        const rows = await dataSource.query<Waiting[]>(
            `SELECT query FROM pg_stat_activity
             WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
        );
        if (rows.length >= sessions) return rows;
        assert.ok(Date.now() < deadline, "timed out waiting for blocked sessions");
        await sleep(5);
    }
}

interface Holder {
    released: Promise<void>;
    release: (failWith?: Error) => void;
}

// Una transaccion que toma el bloqueo y lo conserva hasta que la prueba lo libera (confirmando o con rollback).
async function hold(acquire: () => Promise<unknown>): Promise<Holder> {
    let release!: (failWith?: Error) => void;
    const gate = new Promise<Error | undefined>((resolve) => {
        release = resolve;
    });
    let locked!: () => void;
    const hasLock = new Promise<void>((resolve) => {
        locked = resolve;
    });
    const released = repos.unitOfWork
        .run(async () => {
            await acquire();
            locked();
            const failure = await gate;
            if (failure) throw failure;
        })
        .catch(() => undefined);
    await hasLock;
    return { released, release };
}

async function seedAccount(): Promise<Account> {
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
    await repos.accountRepository.save(account);
    return account;
}

async function waiterOrder(acquire: () => Promise<unknown>, holder: Holder): Promise<string[]> {
    const events: string[] = [];
    const waiter = repos.unitOfWork.run(async () => {
        await acquire();
        events.push("waiter acquired");
    });
    const blocked = await waitForBlocked(1);
    assert.match(blocked[0].query, /FOR UPDATE/i);
    events.push("holder releases");
    holder.release();
    await holder.released;
    await waiter;
    return events;
}

void test("una segunda transaccion que pide la misma cuenta espera a que la primera confirme", async () => {
    const account = await seedAccount();
    const holder = await hold(() => repos.accountRepository.findForUpdate([account.id]));
    const events = await waiterOrder(() => repos.accountRepository.findForUpdate([account.id]), holder);
    assert.deepEqual(events, ["holder releases", "waiter acquired"]);
});

void test("el rollback de la primera transaccion libera el bloqueo para la segunda", async () => {
    const account = await seedAccount();
    const holder = await hold(() => repos.accountRepository.findForUpdate([account.id]));
    const waiter = repos.unitOfWork.run(() => repos.accountRepository.findForUpdate([account.id]));
    await waitForBlocked(1);
    holder.release(new Error("rollback"));
    await holder.released;
    assert.equal((await waiter).length, 1);
});

void test("una cuenta distinta no espera: el bloqueo es por fila", async () => {
    const first = await seedAccount();
    const second = await seedAccount();
    const holder = await hold(() => repos.accountRepository.findForUpdate([first.id]));
    const found = await repos.unitOfWork.run(() => repos.accountRepository.findForUpdate([second.id]));
    assert.equal(found.length, 1);
    holder.release();
    await holder.released;
});

void test("lockForUpdate del hogar y lockGroup de saldos cruzados son el mismo bloqueo en ambos sentidos", async () => {
    const first = await hold(() => repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID));
    assert.deepEqual(await waiterOrder(() => repos.groupRepository.lockForUpdate(DEMO_GROUP_ID), first), [
        "holder releases",
        "waiter acquired",
    ]);
    const second = await hold(() => repos.groupRepository.lockForUpdate(DEMO_GROUP_ID));
    assert.deepEqual(await waiterOrder(() => repos.crossBalanceRepository.lockGroup(DEMO_GROUP_ID), second), [
        "holder releases",
        "waiter acquired",
    ]);
});

void test("findByIdForUpdate bloquea la fila de la compra frente a otra transaccion", async () => {
    const card = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
    });
    await repos.accountRepository.save(card);
    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: card.id,
        description: "Televisor",
        totalAmountInCents: 30_000,
        totalInstallments: 3,
        monthlyPaymentInCents: 10_000,
    });
    await repos.installmentPurchaseRepository.save(purchase);
    const holder = await hold(() => repos.installmentPurchaseRepository.findByIdForUpdate(purchase.id));
    const events = await waiterOrder(() => repos.installmentPurchaseRepository.findByIdForUpdate(purchase.id), holder);
    assert.deepEqual(events, ["holder releases", "waiter acquired"]);
});

void test("transferencias en sentidos opuestos terminan sin interbloqueo ni reintentos y conservan la suma", async () => {
    const register = new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork);
    const [first, second] = [await seedAccount(), await seedAccount()];
    for (const account of [first, second]) {
        await register.execute({
            accountId: account.id,
            type: MovementType.INCOME,
            amountInCents: 1000,
            description: "fondeo",
        });
    }
    const transfer = (from: Account, to: Account) =>
        register.execute({
            accountId: from.id,
            type: MovementType.TRANSFER,
            amountInCents: 10,
            description: "cruce",
            destinationAccountId: to.id,
        });
    const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? transfer(first, second) : transfer(second, first))),
    );
    assert.deepEqual(
        results.filter((result) => result.status === "rejected"),
        [],
    );
    const balances = await Promise.all(
        [first, second].map(async (account) => (await repos.accountRepository.findById(account.id))?.currentBalance),
    );
    assert.equal((balances[0]?.amountInCents ?? 0) + (balances[1]?.amountInCents ?? 0), 2000);
    assert.equal(retries, 0);
});

void test("diez movimientos sobre una cuenta con un pool de cinco conexiones terminan todos sin reintentos", async () => {
    const register = new RegisterMovement(repos.movementRepository, repos.accountRepository, repos.unitOfWork);
    const account = await seedAccount();
    const results = await Promise.allSettled(
        Array.from({ length: 10 }, () =>
            register.execute({
                accountId: account.id,
                type: MovementType.INCOME,
                amountInCents: 10,
                description: "ingreso",
            }),
        ),
    );
    assert.deepEqual(
        results.filter((result) => result.status === "rejected"),
        [],
    );
    assert.equal((await repos.accountRepository.findById(account.id))?.currentBalance.amountInCents, 100);
    assert.equal(retries, 0);
});
