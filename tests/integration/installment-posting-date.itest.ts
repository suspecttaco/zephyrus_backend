import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { AuditLogSink } from "../../src/application/audit-log-sink.js";
import { ChangeInstallmentPostingDate } from "../../src/application/use-cases/installment-purchases/change-installment-posting-date.js";
import { CreateInstallmentPurchaseForOwner } from "../../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { civilToIso } from "../../src/domain/civil-date.js";
import { Account } from "../../src/domain/entities/account.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { connectTestDataSource } from "./postgres-test-support.js";

const NAME = "InstallmentPostingDate1793788740000";

let dataSource: DataSource;

before(async () => {
    // Las escrituras usan el esquema de entidades vigente, así que se migra hasta la última.
    dataSource = await connectTestDataSource({ dropSchema: true });
    await migrateToLatest(dataSource);
});

after(async () => {
    await dataSource.destroy();
});

async function setup() {
    const repos = createPostgresRepositories(dataSource);
    const user = User.create({
        id: randomUUID(),
        email: `${randomUUID()}@example.test`,
        passwordHash: "opaque-hash",
        name: "Ana",
    });
    await repos.userRepository.save(user);
    const card = Account.create({
        id: randomUUID(),
        userId: user.id,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 18,
    });
    await repos.accountRepository.save(card);
    const events = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(repos.auditLogRepository)],
    });
    const now = () => new Date("2026-12-25T18:00:00Z");
    const context = { ownerUserId: user.id, role: UserRole.MEMBER };
    const create = new CreateInstallmentPurchaseForOwner(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        repos.movementRepository,
        repos.unitOfWork,
        events,
        now,
    );
    const change = new ChangeInstallmentPostingDate(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        repos.movementRepository,
        repos.unitOfWork,
        events,
        now,
    );
    const purchase = await create.execute({
        context,
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        postedDate: { year: 2026, month: 12, day: 10 },
    });
    const state = async () => {
        const account = await repos.accountRepository.findById(card.id);
        const stored = await repos.installmentPurchaseRepository.findById(purchase.id);
        return {
            money: [account?.currentBalance.amountInCents, account?.installmentReserved.amountInCents],
            paid: stored?.paidInstallments,
            next: stored?.nextChargeDate ? civilToIso(stored.nextChargeDate) : null,
            posted: stored?.postedDate ? civilToIso(stored.postedDate) : null,
            charges: (await repos.movementRepository.findByInstallmentPurchase(purchase.id))
                .map((movement) => `${String(movement.installmentNumber)}:${movement.date.toISOString().slice(0, 10)}`)
                .sort(),
        };
    };
    return { repos, context, purchase, change, state };
}

const count = async (table: string, column: string): Promise<number> => {
    const rows: { total: string }[] = await dataSource.query(
        `SELECT count(*) AS "total" FROM "${table}" WHERE "${column}" = 'installment_purchase.rescheduled'`,
    );
    return Number(rows[0].total);
};

void test("N93 R4, R5, R7: recalcula en PostgreSQL con evento y auditoria, y los cambios simultaneos se serializan", async () => {
    const world = await setup();
    assert.deepEqual(await world.state(), {
        money: [2_000, 4_000],
        paid: 2,
        next: "2027-01-18",
        posted: "2026-12-10",
        charges: ["1:2026-12-10", "2:2026-12-18"],
    });

    const request = {
        context: world.context,
        purchaseId: world.purchase.id,
        postedDate: { year: 2026, month: 12, day: 20 },
    };
    const results = await Promise.all([world.change.execute(request), world.change.execute(request)]);
    assert.deepEqual(results.map((result) => result.changes.removed.length).sort(), [0, 1]);
    assert.deepEqual(await world.state(), {
        money: [1_000, 5_000],
        paid: 1,
        next: "2027-01-18",
        posted: "2026-12-20",
        charges: ["1:2026-12-20"],
    });
    assert.equal(await count("eventos_dominio", "tipo"), 1);
    assert.equal(await count("audit_logs", "accion"), 1);
});

void test("N93 R16: down quita la columna y los registros del tipo nuevo sin revertir calendarios; up vuelve a aplicar", async () => {
    const charges: unknown[] = await dataSource.query(`SELECT "id" FROM "movements"`);
    const later = migrations.slice(migrations.findIndex((migration) => new migration().name === NAME) + 1);
    const names = later.map((migration) => new migration().name);
    for (const name of [...names].reverse()) assert.equal(await revertLastMigration(dataSource), name);
    assert.equal(await revertLastMigration(dataSource), NAME);
    const columns: unknown[] = await dataSource.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'installment_purchases' AND column_name = 'posted_date'`,
    );
    assert.deepEqual(columns, []);
    assert.equal(await count("eventos_dominio", "tipo"), 0);
    assert.equal(await count("audit_logs", "accion"), 0);
    const kept: unknown[] = await dataSource.query(`SELECT "id" FROM "movements"`);
    assert.equal(kept.length, charges.length);

    assert.deepEqual(await migrateToLatest(dataSource), [NAME, ...names]);
    const world = await setup();
    await world.change.execute({ context: world.context, purchaseId: world.purchase.id, postedDate: null });
    assert.equal((await world.state()).posted, null);
    assert.equal(await count("eventos_dominio", "tipo"), 1);
});
