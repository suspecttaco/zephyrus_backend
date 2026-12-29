import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CARD_CUTOFF_JOB } from "../../src/application/card-cutoff-job.js";
import type { JobContext } from "../../src/application/job-queue.js";
import { createCardCutoffReminderHandler } from "../../src/application/use-cases/notifications/process-card-cutoff-reminder.js";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { openTestDataSource, resetTables } from "./postgres-test-support.js";
import { fixedTimeZoneResolver } from "../../src/application/time-zone-resolver.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

const jobOf = (accountId: string): JobContext => ({
    id: "job",
    name: CARD_CUTOFF_JOB,
    data: { accountId, cutOffDate: "2026-12-15" },
    attempt: 1,
    maxAttempts: 3,
    enqueuedAt: new Date(),
});

void test("R8 R16: varios handlers simultaneos sobre el mismo job dejan una sola fila y ningun error", async () => {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    const account = Account.create({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        name: "Visa",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
    });
    account.applyMovement(MovementType.EXPENSE, Money.fromCents(5_000));
    await repos.accountRepository.save(account);
    const handler = createCardCutoffReminderHandler({
        zones: fixedTimeZoneResolver(),
        accounts: repos.accountRepository,
        preferences: repos.userPreferencesRepository,
        purchases: repos.installmentPurchaseRepository,
        notifications: repos.notificationRepository,
        now: () => new Date("2026-12-13T18:00:00Z"),
    });
    const results = await Promise.all(Array.from({ length: 6 }, () => handler(jobOf(account.id))));
    assert.ok(results.every((result) => result.outcome === "ack"));
    const [{ total }] = await dataSource.query<{ total: string }[]>(
        `SELECT count(*) AS total FROM notificaciones WHERE cuenta_id = $1`,
        [account.id],
    );
    assert.equal(Number(total), 1);
});
