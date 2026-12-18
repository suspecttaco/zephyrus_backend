import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PreferencesTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { CreateInstallmentPurchaseForOwner } from "../src/application/use-cases/installment-purchases/create-installment-purchase-for-owner.js";
import { PayInstallment } from "../src/application/use-cases/pay-installment.js";
import { Account } from "../src/domain/entities/account.js";
import { InstallmentPurchase } from "../src/domain/entities/installment-purchase.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { AccountType, PurchaseCycle, UserRole } from "../src/domain/enums.js";
import { BusinessConflictError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const MAZATLAN = "America/Mazatlan";
const ISO_TIME = new Date("2026-12-01T00:00:00Z");
// 23:30 del 14 en UTC-7 y 00:30 del 15 en UTC-6.
const LATE = "2026-12-15T06:30:00Z";

function setup(start = LATE) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    let now = new Date(start);
    const zones = new PreferencesTimeZoneResolver(repos.userPreferencesRepository);
    const user = async (zone: string | null) => {
        const id = randomUUID();
        if (zone !== null) {
            await repos.userPreferencesRepository.save(
                UserPreferences.empty(id).apply({ timeZone: zone }, ISO_TIME).preferences,
            );
        }
        return id;
    };
    const card = async (userId: string) => {
        const account = Account.create({
            id: randomUUID(),
            userId,
            name: "Visa",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay: 15,
        });
        await repos.accountRepository.save(account);
        return account;
    };
    const seed = async (account: Account, today: { year: number; month: number; day: number }) => {
        const purchase = InstallmentPurchase.create({
            id: randomUUID(),
            accountId: account.id,
            description: "Laptop",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
            schedule: { chargeDay: 15, today, cycle: PurchaseCycle.NEXT },
        });
        account.reserveCredit(purchase.remainingDebt);
        await repos.accountRepository.save(account);
        await repos.installmentPurchaseRepository.save(purchase);
        return purchase;
    };
    const charge = new ChargeInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        undefined,
        zones,
    );
    const pay = new PayInstallment(
        repos.installmentPurchaseRepository,
        repos.movementRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => now,
        undefined,
        zones,
    );
    const create = new CreateInstallmentPurchaseForOwner(
        repos.installmentPurchaseRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => now,
        zones,
    );
    return {
        repos,
        user,
        card,
        seed,
        charge,
        pay,
        create,
        setNow: (iso: string) => {
            now = new Date(iso);
        },
    };
}

const FIRST_CHARGE_DAY = { year: 2026, month: 11, day: 20 };

void test("N81 R8: el cargo automatico no vence a las 23:30 locales del 14 en UTC-7 y si en UTC-6, y su fecha es la medianoche de la zona", async () => {
    const world = setup();
    const mazatlan = await world.card(await world.user(MAZATLAN));
    const mexico = await world.card(await world.user(null));
    const mine = await world.seed(mazatlan, FIRST_CHARGE_DAY);
    const theirs = await world.seed(mexico, FIRST_CHARGE_DAY);
    assert.deepEqual(mine.nextChargeDate, { year: 2026, month: 12, day: 15 });

    assert.deepEqual(await world.charge.execute({ purchaseId: mine.id, installmentNumber: 1, now: new Date(LATE) }), {
        charged: 0,
    });
    assert.deepEqual(await world.charge.execute({ purchaseId: theirs.id, installmentNumber: 1, now: new Date(LATE) }), {
        charged: 1,
    });
    const [movement] = await world.repos.movementRepository.findByAccount(mexico.id);
    assert.equal(movement.date.toISOString(), "2026-12-15T06:00:00.000Z");

    const midnight = new Date("2026-12-15T07:00:00Z");
    assert.deepEqual(await world.charge.execute({ purchaseId: mine.id, installmentNumber: 1, now: midnight }), {
        charged: 1,
    });
    const [local] = await world.repos.movementRepository.findByAccount(mazatlan.id);
    assert.equal(local.date.toISOString(), "2026-12-15T07:00:00.000Z");
});

void test("N81 R8: 23:59 y 00:00 de cada zona en el borde del cargo", async () => {
    const world = setup();
    const mazatlan = await world.card(await world.user(MAZATLAN));
    const mexico = await world.card(await world.user(null));
    const mine = await world.seed(mazatlan, FIRST_CHARGE_DAY);
    const theirs = await world.seed(mexico, FIRST_CHARGE_DAY);
    const at = (purchase: InstallmentPurchase, iso: string) =>
        world.charge.execute({ purchaseId: purchase.id, installmentNumber: 1, now: new Date(iso) });
    assert.deepEqual(await at(theirs, "2026-12-15T05:59:00Z"), { charged: 0 });
    assert.deepEqual(await at(mine, "2026-12-15T06:59:00Z"), { charged: 0 });
    assert.deepEqual(await at(theirs, "2026-12-15T06:00:00Z"), { charged: 1 });
    assert.deepEqual(await at(mine, "2026-12-15T07:00:00Z"), { charged: 1 });
});

void test("N81 R8: el dia siguiente al corte pagar sigue siendo el ciclo cargado en UTC-7 (23:30 del 15) y ya es el siguiente en UTC-6", async () => {
    const world = setup();
    const mazatlan = await world.card(await world.user(MAZATLAN));
    const mexico = await world.card(await world.user(null));
    const mine = await world.seed(mazatlan, FIRST_CHARGE_DAY);
    const theirs = await world.seed(mexico, FIRST_CHARGE_DAY);
    for (const purchase of [mine, theirs]) {
        purchase.chargeNext(15);
        await world.repos.installmentPurchaseRepository.save(purchase);
    }
    world.setNow("2026-12-16T06:30:00Z");

    await assert.rejects(world.pay.execute({ purchaseId: mine.id }), BusinessConflictError);
    const paid = await world.pay.execute({ purchaseId: theirs.id });
    assert.equal(paid.installmentNumber, 2);
    world.setNow("2026-12-16T07:00:00Z");
    assert.equal((await world.pay.execute({ purchaseId: mine.id })).installmentNumber, 2);
});

void test("N81 R8: crear una compra calcula el primer cargo con el dia civil de la zona del dueno", async () => {
    const world = setup();
    const mine = await world.card(await world.user(MAZATLAN));
    const theirs = await world.card(await world.user(null));
    const base = { description: "TV", totalAmountInCents: 6_000, totalInstallments: 6, monthlyPaymentInCents: 1_000 };
    const first = await world.create.execute({
        context: { ownerUserId: mine.userId, role: UserRole.MEMBER },
        accountId: mine.id,
        ...base,
    });
    const second = await world.create.execute({
        context: { ownerUserId: theirs.userId, role: UserRole.MEMBER },
        accountId: theirs.id,
        ...base,
    });
    assert.deepEqual(first.nextChargeDate, { year: 2026, month: 12, day: 15 });
    assert.deepEqual(second.nextChargeDate, { year: 2027, month: 1, day: 15 });
});

void test("N81 R8: el chargeDay y nextChargeDate persistidos no se tocan al cambiar de zona", async () => {
    const world = setup();
    const userId = await world.user(null);
    const account = await world.card(userId);
    const purchase = await world.seed(account, FIRST_CHARGE_DAY);
    const before = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    await world.repos.userPreferencesRepository.save(
        UserPreferences.empty(userId).apply({ timeZone: MAZATLAN }, ISO_TIME).preferences,
    );
    const after = await world.repos.installmentPurchaseRepository.findById(purchase.id);
    assert.deepEqual([after?.chargeDay, after?.nextChargeDate], [before?.chargeDay, before?.nextChargeDate]);
});
