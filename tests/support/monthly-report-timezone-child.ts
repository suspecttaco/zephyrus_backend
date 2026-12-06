import { GetMonthlyReport } from "../../src/application/use-cases/reports/get-monthly-report.js";
import { UserRole } from "../../src/domain/enums.js";
import { MovementType } from "../../src/domain/enums.js";
import { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { DEMO_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { addAccount, addMovement } from "./report-facts.js";

const repos = createMemoryRepositories({ seedCatalog: false });
await seedFixtures(repos);
const account = await addAccount(repos, { name: "Nomina" });
const instants: [string, number][] = [
    ["2026-11-01T05:59:59.999Z", 1],
    ["2026-11-01T06:00:00.000Z", 2],
    ["2026-12-01T05:59:59.500Z", 4],
    ["2026-12-01T06:00:00.000Z", 8],
    ["2027-02-01T05:30:00.000Z", 16],
];
for (const [date, amountInCents] of instants) {
    await addMovement(repos, account.id, { amountInCents, date: new Date(date) });
}
await addMovement(repos, account.id, {
    type: MovementType.INCOME,
    amountInCents: 1_000,
    date: new Date("2026-11-15T12:00:00Z"),
});

const report = new GetMonthlyReport({
    accounts: repos.accountRepository,
    groups: repos.groupRepository,
    memberships: repos.groupMembershipRepository,
    reportData: repos.reportDataRepository,
    installmentPurchases: repos.installmentPurchaseRepository,
    now: () => new Date("2026-11-24T18:00:00Z"),
});
const context = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
const months = [
    undefined,
    { year: 2026, month: 12 },
    { year: 2027, month: 1 },
    { year: 2027, month: 2 },
    { year: 2028, month: 2 },
];
const results = [];
for (const month of months) results.push(await report.execute({ context, month }));
process.stdout.write(JSON.stringify(results));
