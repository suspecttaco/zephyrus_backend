import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { GetInstallmentPurchasesSummary } from "../../src/application/use-cases/installment-purchases/get-installment-purchases-summary.js";
import { ListInstallmentPurchases } from "../../src/application/use-cases/installment-purchases/list-installment-purchases.js";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import type { ContractRepositories } from "../contracts/repository-contract.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const THIRD_USER_ID = "99999999-9999-4999-8999-999999999999";
const CARDS = 200;
const PER_CARD = 10;
const NOW = new Date("2026-12-20T18:00:00Z");

interface Captured {
    query: string;
    parameters: unknown[];
}

function ignore(): void {
    return undefined;
}

let migrated: DataSource;
let observed: DataSource;
let captured: Captured[] = [];

before(async () => {
    migrated = await openTestDataSource();
    observed = await connectTestDataSource({
        logging: ["query"],
        logger: {
            logQuery(query: string, parameters?: unknown[]) {
                captured.push({ query, parameters: parameters ?? [] });
            },
            logQueryError: ignore,
            logQuerySlow: ignore,
            logSchemaBuild: ignore,
            logMigration: ignore,
            log: ignore,
        },
    });
});

after(async () => {
    await observed.destroy();
    await migrated.destroy();
});

beforeEach(async () => {
    await createPostgresBackend(migrated);
    captured = [];
});

async function seedVolume(): Promise<void> {
    await migrated.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         VALUES ($1, 'third@example.test', 'h', 'Tercero', 'MEMBER', now())`,
        [THIRD_USER_ID],
    );
    await migrated.query(
        `INSERT INTO accounts (id, user_id, name, type, balance_cents, credit_limit_cents, cut_off_day, installment_reserved_cents, created_at)
         SELECT gen_random_uuid(), ($1::uuid[])[(n % 3) + 1], 'Tarjeta ' || n, 'CREDIT', 0, 100000000, 15, 0, now()
         FROM generate_series(1, ${String(CARDS)}) AS n`,
        [[DEMO_USER_ID, OTHER_USER_ID, THIRD_USER_ID]],
    );
    await migrated.query(
        `INSERT INTO installment_purchases (id, account_id, description, total_amount_cents, total_installments, paid_installments,
             advanced_installments, partial_paid_cents, monthly_payment_cents, active, charge_day, next_charge_date, start_date, created_at)
         SELECT gen_random_uuid(), a.id, 'Compra ' || n, 6000, 6, CASE WHEN n = ${String(PER_CARD)} THEN 6 ELSE 0 END, 0, 0, 1000,
                n <> ${String(PER_CARD)}, 6,
                CASE WHEN n = ${String(PER_CARD)} THEN NULL ELSE date '2027-01-01' + ((a.seq + n) % 60)::int END,
                timestamptz '2026-10-01T00:00:00Z', timestamptz '2026-10-01T00:00:00Z' + ((a.seq * 100 + n) || ' seconds')::interval
         FROM accounts a CROSS JOIN generate_series(1, ${String(PER_CARD)}) AS n`,
    );
    await migrated.query("ANALYZE accounts");
    await migrated.query("ANALYZE installment_purchases");
}

function listUseCase(repos: ContractRepositories): ListInstallmentPurchases {
    return new ListInstallmentPurchases(repos.installmentPurchaseRepository, repos.accountRepository);
}

async function listAll(
    useCase: ListInstallmentPurchases,
    userId: string,
    sortBy: "nextChargeDate" | "createdAt",
    order: "asc" | "desc",
) {
    const items = [];
    for (let page = 1; ; page += 1) {
        const result = await useCase.execute({
            context: { ownerUserId: userId, role: UserRole.MEMBER },
            query: { page, limit: 100, sortBy, order },
        });
        items.push(...result.items);
        if (items.length >= result.total) return { items, total: result.total };
    }
}

void test("N83 R8: 200 tarjetas y 2000 compras: la pagina 1 y la 10 traen 20 filas, total correcto, orden total y aislamiento por usuario", async () => {
    await seedVolume();
    const repos = createPostgresRepositories(migrated);
    const useCase = listUseCase(repos);
    for (const userId of [DEMO_USER_ID, OTHER_USER_ID, THIRD_USER_ID]) {
        const [row] = await migrated.query<{ total: string }[]>(
            `SELECT count(*) AS total FROM installment_purchases p JOIN accounts a ON a.id = p.account_id WHERE a.user_id = $1`,
            [userId],
        );
        const mine = new Set(
            (await migrated.query<{ id: string }[]>(`SELECT id FROM accounts WHERE user_id = $1`, [userId])).map(
                (account) => account.id,
            ),
        );
        const context = { ownerUserId: userId, role: UserRole.MEMBER };
        const query = { limit: 20, sortBy: "nextChargeDate", order: "asc" } as const;
        const first = await useCase.execute({ context, query: { page: 1, ...query } });
        const tenth = await useCase.execute({ context, query: { page: 10, ...query } });
        assert.equal(first.total, Number(row.total));
        assert.equal(first.items.length, 20);
        assert.equal(tenth.items.length, 20);
        const everything = await listAll(useCase, userId, "nextChargeDate", "asc");
        assert.equal(everything.total, Number(row.total));
        assert.equal(new Set(everything.items.map((item) => item.purchase.id)).size, Number(row.total));
        assert.deepEqual(
            tenth.items.map((item) => item.purchase.id),
            everything.items.slice(180, 200).map((item) => item.purchase.id),
        );
        assert.ok(everything.items.every((item) => mine.has(item.purchase.accountId)));
        const keys = everything.items.map((item) => item.purchase);
        for (let index = 1; index < keys.length; index += 1) {
            const before = keys[index - 1];
            const current = keys[index];
            if (before.isActive !== current.isActive) {
                assert.ok(before.isActive && !current.isActive);
                continue;
            }
            const left = before.nextChargeDate;
            const right = current.nextChargeDate;
            if (left === null || right === null) {
                assert.ok(right === null);
                continue;
            }
            const leftKey = left.year * 10_000 + left.month * 100 + left.day;
            const rightKey = right.year * 10_000 + right.month * 100 + right.day;
            assert.ok(leftKey <= rightKey);
            if (leftKey === rightKey) assert.ok(before.createdAt.getTime() <= current.createdAt.getTime());
        }
        const desc = await listAll(useCase, userId, "nextChargeDate", "desc");
        assert.deepEqual(
            desc.items.map((item) => item.purchase.id),
            everything.items.map((item) => item.purchase.id).reverse(),
        );
    }
});

async function explain(statement: Captured): Promise<string> {
    return observed.transaction(async (manager) => {
        await manager.query("SET LOCAL enable_seqscan = off");
        const rows = await manager.query<Record<string, string>[]>(`EXPLAIN ${statement.query}`, statement.parameters);
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
}

function statementWith(...fragments: string[]): Captured {
    const found = captured.find(
        (entry) =>
            entry.query.startsWith("SELECT") &&
            entry.query.includes(`"installment_purchases"`) &&
            fragments.every((fragment) => entry.query.includes(fragment)),
    );
    assert.ok(found, `no se capturo ${fragments.join(" ")}`);
    return found;
}

void test("N83 R8, R16: la busqueda global, el conteo y la lectura de activas usan ix_installment_purchases_account_id sin barrido secuencial", async () => {
    await seedVolume();
    const repos = createPostgresRepositories(observed);
    const cards = (await repos.accountRepository.findByUser(DEMO_USER_ID)).map((account) => account.id);
    captured = [];
    await repos.installmentPurchaseRepository.search({
        page: 3,
        limit: 20,
        accountIds: cards,
        sortBy: "nextChargeDate",
        order: "asc",
    });
    await repos.installmentPurchaseRepository.countByAccounts(cards);
    await repos.installmentPurchaseRepository.findActiveByAccounts(cards);
    for (const fragments of [["LIMIT"], ["GROUP BY"], [`"p"."active" = true`]]) {
        const plan = await explain(statementWith(...fragments));
        assert.doesNotMatch(plan, /Seq Scan/, fragments.join(" "));
    }
    // Las activas pueden resolverse con el indice parcial de next_charge_date: lo que importa es no barrer la tabla.
    for (const fragments of [["LIMIT"], ["GROUP BY"]]) {
        assert.match(await explain(statementWith(...fragments)), /ix_installment_purchases_account_id/);
    }
    const search = statementWith("LIMIT");
    assert.match(search.query, /NULLS LAST/);
});

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function seedParityWorld(repos: ContractRepositories): Promise<void> {
    const card = async (n: number, userId: string, name: string, type = AccountType.CREDIT) =>
        repos.accountRepository.save(
            Account.create({
                id: uuid(n),
                userId,
                name,
                type,
                creditLimitInCents: type === AccountType.CREDIT ? 10_000_000 : undefined,
                cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
            }),
        );
    await card(1, DEMO_USER_ID, "Visa Oro");
    await card(2, DEMO_USER_ID, "Mastercard Azul");
    await card(3, DEMO_USER_ID, "Nomina", AccountType.DEBIT);
    await card(4, OTHER_USER_ID, "Ajena");
    const plan = (
        n: number,
        accountId: number,
        next: { year: number; month: number; day: number } | null,
        extra: { total?: number; monthly?: number; paid?: number; partial?: number; state?: string } = {},
    ) => {
        const total = extra.total ?? 6;
        const monthly = extra.monthly ?? 1_000;
        const state = extra.state ?? "ACTIVE";
        const created = new Date(Date.UTC(2026, 9, 1, 0, 0, n));
        return InstallmentPurchase.restore({
            id: uuid(100 + n),
            accountId: uuid(accountId),
            description: `Compra ${String(n)}`,
            totalAmount: Money.fromCents(total * monthly),
            totalInstallments: total,
            paidInstallments: state === "SETTLED" ? total : (extra.paid ?? 0),
            advancedInstallments: 0,
            partialPaidInCents: extra.partial ?? 0,
            monthlyPayment: Money.fromCents(monthly),
            active: state === "ACTIVE",
            chargeDay: 6,
            nextChargeDate: state === "ACTIVE" ? next : null,
            startDate: created,
            createdAt: created,
        });
    };
    const plans = [
        plan(1, 1, { year: 2026, month: 12, day: 20 }, { total: 10, monthly: 50_000, paid: 2 }),
        plan(2, 2, { year: 2026, month: 12, day: 29 }, { total: 12, monthly: 150_000 }),
        plan(3, 1, { year: 2026, month: 12, day: 29 }, { total: 3, monthly: 300, paid: 2, partial: 100 }),
        plan(4, 2, null, {}),
        plan(5, 1, null, { state: "SETTLED" }),
        plan(6, 2, null, { state: "CANCELLED", paid: 1 }),
        plan(7, 4, { year: 2026, month: 12, day: 21 }, {}),
    ];
    for (const item of plans) await repos.installmentPurchaseRepository.save(item);
}

void test("N83 R12-R16: el listado global y el resumen dan lo mismo en memoria y en PostgreSQL", async () => {
    const memory = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(memory);
    const postgres = (await createPostgresBackend(migrated)).repos;
    await seedParityWorld(memory);
    await seedParityWorld(postgres);

    const context = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
    const queries = [
        { sortBy: "nextChargeDate", order: "asc" },
        { sortBy: "nextChargeDate", order: "desc" },
        { sortBy: "createdAt", order: "desc" },
        { sortBy: "monthlyPaymentInCents", order: "asc" },
    ] as const;
    for (const sort of queries) {
        for (const active of [undefined, true, false]) {
            for (const limit of [2, 100]) {
                const run = async (repos: ContractRepositories) => {
                    const pages = [];
                    for (let page = 1; page <= (limit === 2 ? 4 : 1); page += 1) {
                        const result = await listUseCase(repos).execute({
                            context,
                            active,
                            query: { page, limit, ...sort },
                        });
                        pages.push({
                            total: result.total,
                            rows: result.items.map((item) => [item.purchase.id, item.accountName]),
                        });
                    }
                    return pages;
                };
                assert.deepEqual(await run(postgres), await run(memory), JSON.stringify({ sort, active, limit }));
            }
        }
    }

    const summaryOf = (repos: ContractRepositories) =>
        new GetInstallmentPurchasesSummary(
            repos.accountRepository,
            repos.installmentPurchaseRepository,
            () => NOW,
        ).execute({
            context,
        });
    const fromMemory = await summaryOf(memory);
    assert.deepEqual(await summaryOf(postgres), fromMemory);
    assert.equal(fromMemory.activePlans, 4);
    assert.equal(fromMemory.totalDebtInCents, 400_000 + 1_800_000 + 200 + 6_000);
    assert.deepEqual(fromMemory.counts.finished, { purchases: 2, cards: 2 });
    assert.equal(fromMemory.nextCharge?.date, "2026-12-20");
});
