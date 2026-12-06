import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { HouseholdDebtNotifier } from "../src/application/use-cases/household-debts/household-debt-notifier.js";
import {
    CancelHouseholdDebt,
    DisputeHouseholdDebt,
} from "../src/application/use-cases/household-debts/household-debt-transitions.js";
import { RegisterHouseholdDebtCollection } from "../src/application/use-cases/household-debts/register-household-debt-collection.js";
import { UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures, DEMO_USER_ID, OTHER_USER_ID } from "./contracts/fixtures.js";
import { seedDebtWorld } from "./contracts/household-debt-repository-contract.js";

const WRITES = /^(save|createMany|recordDebt|reverseDebt|applyCollection|adjust|add)/;

// Registra cada llamada de un repositorio en un orden global para comprobar que los bloqueos preceden a toda escritura.
function spied<T extends object>(name: string, target: T, log: string[]): T {
    return new Proxy(target, {
        get(source, key, receiver) {
            const value = Reflect.get(source, key, receiver) as unknown;
            if (typeof value !== "function" || typeof key !== "string") return value;
            return (...args: unknown[]) => {
                log.push(`${name}.${key}`);
                return (value as (...rest: unknown[]) => unknown).apply(source, args);
            };
        },
    });
}

async function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const seeded = await seedDebtWorld(repos);
    const debt = seeded.debtOn((await seeded.expense()).id);
    await repos.householdDebtRepository.save(debt);
    const log: string[] = [];
    const ledger = new CrossBalanceLedger(spied("balances", repos.crossBalanceRepository, log));
    await ledger.recordDebt(debt.groupId, debt.debtorUserId, debt.creditorUserId, Money.fromCents(debt.amountInCents));
    const access = {
        groups: spied("groups", repos.groupRepository, log),
        memberships: repos.groupMembershipRepository,
        debts: spied("debts", repos.householdDebtRepository, log),
    };
    const notifier = new HouseholdDebtNotifier(repos.notificationRepository, repos.userRepository);
    const creditor = { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER };
    const debtor = { ownerUserId: OTHER_USER_ID, role: UserRole.MEMBER };
    log.length = 0;
    return { repos, debt, log, access, ledger, notifier, creditor, debtor };
}

const firstWrite = (log: string[]): number => log.findIndex((entry) => WRITES.test(entry.split(".")[1]));

function assertLockedBeforeWrite(log: string[]): void {
    const group = log.indexOf("groups.lockForUpdate");
    const ledger = log.indexOf("balances.lockGroup");
    const debt = log.indexOf("debts.findByIdForUpdate");
    assert.ok(group >= 0 && ledger >= 0 && debt >= 0, log.join(","));
    assert.ok(group < ledger && ledger < debt, `orden hogar -> libro -> deuda: ${log.join(",")}`);
    assert.ok(debt < firstWrite(log), `el bloqueo precede a toda escritura: ${log.join(",")}`);
}

void test("R15: cobrar bloquea el hogar, luego el libro y luego la deuda antes de escribir", async () => {
    const w = await world();
    await new RegisterHouseholdDebtCollection(
        w.access,
        w.repos.householdDebtCollectionRepository,
        w.ledger,
        w.notifier,
    ).execute({ context: w.creditor, debtId: w.debt.id, amountInCents: 100 });
    assertLockedBeforeWrite(w.log);
});

void test("R15: disputar bloquea el hogar, luego el libro y luego la deuda antes de escribir", async () => {
    const w = await world();
    const dispute = new DisputeHouseholdDebt({ access: w.access, ledger: w.ledger, notifier: w.notifier });
    await dispute.execute({ context: w.debtor, debtId: w.debt.id, reason: "no" });
    assertLockedBeforeWrite(w.log);
});

void test("R15: anular bloquea en el mismo orden y revierte el saldo despues de bloquear", async () => {
    const w = await world();
    await new CancelHouseholdDebt({ access: w.access, ledger: w.ledger, notifier: w.notifier }).execute({
        context: w.creditor,
        debtId: w.debt.id,
    });
    assertLockedBeforeWrite(w.log);
    assert.ok(w.log.some((entry) => entry.startsWith("balances.") && entry !== "balances.lockGroup"));
});

void test("R15: una deuda inexistente falla sin bloquear el hogar ni escribir", async () => {
    const w = await world();
    await assert.rejects(
        new RegisterHouseholdDebtCollection(
            w.access,
            w.repos.householdDebtCollectionRepository,
            w.ledger,
            w.notifier,
        ).execute({ context: w.creditor, debtId: "00000000-0000-4000-8000-000000000999", amountInCents: 1 }),
    );
    assert.equal(w.log.includes("groups.lockForUpdate"), false);
    assert.equal(firstWrite(w.log), -1);
});
