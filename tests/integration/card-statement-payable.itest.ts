import { billedAtCutOff as asHistoric } from "../support/historic-movement.js";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, MovementType, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { counting } from "../support/counting-repositories.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";

// Mediodia del 20 dic 2026 en Ciudad de Mexico.
const NOW = new Date("2026-12-20T19:00:00.000Z");
const clock = fakeClock();
const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });

let dataSource: DataSource;
let running: RunningApp;
let repos: ReturnType<typeof createPostgresRepositories>;
let movementReads: Record<string, number | undefined>;

before(async () => {
    dataSource = await openTestDataSource();
    await resetTables(dataSource);
    repos = createPostgresRepositories(dataSource);
    const counted = counting(repos.movementRepository);
    movementReads = counted.calls;
    running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            movementRepository: counted.repo,
            ...dormantProjection(repos),
            requestLogging: false,
            now: () => NOW,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService,
                now: clock.now,
            },
        }),
    );
});

after(async () => {
    await running.close();
    await dataSource.destroy();
});

async function owner(): Promise<{ user: User; token: string }> {
    const user = User.create({
        id: randomUUID(),
        email: `u-${randomUUID().slice(0, 12)}@example.test`,
        passwordHash: "not-a-real-hash",
        name: "Persona",
        role: UserRole.MEMBER,
    });
    await repos.userRepository.save(user);
    return { user, token: (await tokenService.sign(user.id)).accessToken };
}

async function get(token: string, path: string): Promise<{ status: number; body: unknown }> {
    const response = await fetch(`${running.baseURL}${path}`, { headers: { authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() };
}

async function card(userId: string, name: string, cutOffDay: number, cycle: PurchaseCycle): Promise<Account> {
    const account = Account.create({
        id: randomUUID(),
        userId,
        name,
        type: AccountType.CREDIT,
        creditLimitInCents: 10_000_000,
        cutOffDay,
        paymentDueDays: 20,
        cutOffDayPurchaseCycle: cycle,
    });
    await repos.accountRepository.save(account);
    return account;
}

async function spend(
    account: Account,
    cents: number,
    date: string,
    extra: { postedDate?: CivilDate; installmentPurchaseId?: string; billedAtCutOff?: boolean } = {},
): Promise<void> {
    account.applyMovement(MovementType.EXPENSE, Money.fromCents(cents));
    await repos.accountRepository.save(account);
    const movement = Movement.create({
        id: randomUUID(),
        accountId: account.id,
        type: MovementType.EXPENSE,
        amountInCents: cents,
        description: "Compra",
        date: new Date(date),
        postedDate: extra.postedDate ?? null,
        installmentPurchaseId: extra.installmentPurchaseId ?? null,
        installmentNumber: extra.installmentPurchaseId === undefined ? null : 1,
    });
    await repos.movementRepository.save(extra.billedAtCutOff ? asHistoric(movement) : movement);
}

type Row = Record<string, unknown>;
const statement = (row: Row) => [
    row.statementBalanceInCents,
    row.statementPaidInCents,
    row.payableInCents,
    row.unbilledInCents,
];

void test("R9 R11: several cards, a deferred posting, a historic cutoff-day installment and a payment over PostgreSQL in one band read", async () => {
    const { user, token } = await owner();
    const azul = await card(user.id, "Azul", 6, PurchaseCycle.NEXT);
    const verde = await card(user.id, "Verde", 18, PurchaseCycle.NEXT);
    const roja = await card(user.id, "Roja", 6, PurchaseCycle.CLOSING);
    const debit = Account.create({ id: randomUUID(), userId: user.id, name: "Nomina", type: AccountType.DEBIT });
    debit.applyMovement(MovementType.INCOME, Money.fromCents(1_000_000));
    await repos.accountRepository.save(debit);

    await spend(azul, 100_000, "2026-11-20T19:00:00Z");
    await spend(azul, 8_000, "2026-12-03T19:00:00Z", { postedDate: { year: 2026, month: 12, day: 8 } });
    await spend(azul, 30_000, "2026-12-10T19:00:00Z");
    debit.transferOut(Money.fromCents(40_000));
    azul.payCard(Money.fromCents(40_000));
    await repos.accountRepository.save(debit);
    await repos.accountRepository.save(azul);
    await repos.movementRepository.save(
        Movement.create({
            id: randomUUID(),
            accountId: debit.id,
            destinationAccountId: azul.id,
            type: MovementType.TRANSFER,
            amountInCents: 40_000,
            description: "Pago de tarjeta",
            date: new Date("2026-12-15T19:00:00Z"),
        }),
    );

    const purchase = InstallmentPurchase.create({
        id: randomUUID(),
        accountId: verde.id,
        description: "Laptop",
        totalAmountInCents: 18_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 3_000,
        schedule: { chargeDay: 18, today: { year: 2026, month: 10, day: 1 }, cycle: null },
    });
    await repos.installmentPurchaseRepository.save(purchase);
    await spend(verde, 2_000, "2026-11-10T19:00:00Z");
    await spend(verde, 3_000, "2026-12-18T19:00:00Z", { installmentPurchaseId: purchase.id, billedAtCutOff: true });
    await spend(verde, 5_000, "2026-12-18T19:00:00Z");

    await spend(roja, 4_000, "2026-12-06T19:00:00Z");
    await spend(roja, 1_000, "2026-12-07T19:00:00Z");

    const before = movementReads.findByAccountsInBand ?? 0;
    const cutoffs = await get(token, "/api/v1/cuentas/cortes");
    assert.equal(cutoffs.status, 200);
    assert.equal((movementReads.findByAccountsInBand ?? 0) - before, 1);
    const rows = cutoffs.body as Row[];
    const byName = (name: string): Row => rows.find((row) => row.name === name) ?? assert.fail(name);
    assert.deepEqual(statement(byName("Azul")), [100_000, 40_000, 60_000, 38_000]);
    assert.deepEqual(statement(byName("Verde")), [5_000, 0, 5_000, 5_000]);
    assert.deepEqual(statement(byName("Roja")), [4_000, 0, 4_000, 1_000]);
    assert.equal(byName("Azul").statementDueDate, "2026-12-26");

    const board = await get(token, "/api/v1/tablero");
    assert.equal(board.status, 200);
    assert.equal((movementReads.findByAccountsInBand ?? 0) - before, 2);
    const owes = (board.body as Row).owes as Row;
    // Verde vence el 7 ene y lo posterior al corte de las tres tambien entra.
    assert.equal((owes.month as Row).cardsInCents, 98_000 + 10_000 + 5_000);
});
