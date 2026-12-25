import { billedAtCutOff } from "./support/historic-movement.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    classifyCardMovement,
    loadStatementActivity,
    type StatementCard,
} from "../src/application/statement-activity.js";
import { MovementType, PurchaseCycle } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { counting } from "./support/counting-repositories.js";
import { seedMovement } from "./support/statement-cycle-world.js";
import {
    MAZATLAN,
    charge,
    initialDebt,
    newCard,
    newDebit,
    newId,
    pay,
    refund,
} from "./support/statement-payable-world.js";

const TODAY = { year: 2026, month: 12, day: 20 };
const USER = randomUUID();

const world = () => createMemoryRepositories({ seedCatalog: false });
const load = async (repos: ReturnType<typeof world>, cards: StatementCard[], limit?: number) =>
    loadStatementActivity(repos.movementRepository, cards, TODAY, MAZATLAN, limit);

void test("R2: a charge, an incoming transfer and an income are classified as charge, payment and other credit", () => {
    const base = { accountId: "card", destinationAccountId: null };
    assert.equal(classifyCardMovement("card", { ...base, type: MovementType.EXPENSE }), "CHARGE");
    assert.equal(classifyCardMovement("card", { ...base, type: MovementType.INCOME }), "OTHER_CREDIT");
    assert.equal(
        classifyCardMovement("card", { ...base, type: MovementType.TRANSFER, destinationAccountId: "x" }),
        "CHARGE",
    );
    assert.equal(
        classifyCardMovement("card", { accountId: "debit", destinationAccountId: "card", type: MovementType.TRANSFER }),
        "PAYMENT",
    );
    assert.equal(
        classifyCardMovement("card", { accountId: "a", destinationAccountId: "b", type: MovementType.TRANSFER }),
        null,
    );
});

void test("R2: a refund INCOME is another credit and an incoming TRANSFER is a payment", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    const debit = await newDebit(repos, USER);
    await charge(repos, card, 50_000, "2026-12-10T19:00:00Z");
    await refund(repos, card, 7_000, "2026-12-12T19:00:00Z");
    await pay(repos, debit, card, 9_000, "2026-12-15T19:00:00Z");
    const activity = (await load(repos, [card]))?.get(card.id);
    assert.deepEqual(activity, {
        chargesAfterInCents: 50_000,
        paymentsAfterInCents: 9_000,
        otherCreditsAfterInCents: 7_000,
    });
});

void test("R11: one band read serves one card and six cards, and none without cards", async () => {
    for (const count of [1, 6]) {
        const repos = world();
        const cards: StatementCard[] = [];
        for (let index = 0; index < count; index += 1) {
            const card = await newCard(repos, USER, { cutOffDay: 6, name: `Tarjeta ${String(index)}` });
            await charge(repos, card, 1_000 * (index + 1), "2026-12-10T19:00:00Z");
            cards.push(card);
        }
        const counted = counting(repos.movementRepository);
        const result = await loadStatementActivity(counted.repo, cards, TODAY, MAZATLAN);
        assert.deepEqual(counted.calls, { findByAccountsInBand: 1 });
        assert.deepEqual(
            cards.map((card) => result?.get(card.id)?.chargesAfterInCents),
            cards.map((_, index) => 1_000 * (index + 1)),
        );
    }
    const counted = counting(world().movementRepository);
    assert.deepEqual([...((await loadStatementActivity(counted.repo, [], TODAY, MAZATLAN)) ?? [])], []);
    assert.deepEqual(counted.calls, {});
});

void test("R12: movements of another user's cards and unrelated accounts never add up", async () => {
    const repos = world();
    const mine = await newCard(repos, USER, { cutOffDay: 6 });
    const other = await newCard(repos, randomUUID(), { cutOffDay: 6 });
    await charge(repos, mine, 4_000, "2026-12-10T19:00:00Z");
    await charge(repos, other, 99_000, "2026-12-10T19:00:00Z");
    const activity = (await load(repos, [mine]))?.get(mine.id);
    assert.equal(activity?.chargesAfterInCents, 4_000);
});

void test("R9: movements up to the cutoff belong to the statement and later ones do not", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    await charge(repos, card, 1_000, "2026-11-20T19:00:00Z");
    await charge(repos, card, 2_000, "2026-12-05T19:00:00Z");
    await charge(repos, card, 4_000, "2026-12-06T19:00:00Z");
    await charge(repos, card, 8_000, "2026-12-07T19:00:00Z");
    assert.equal((await load(repos, [card]))?.get(card.id)?.chargesAfterInCents, 12_000);
});

void test("R9: a deferred posting dated before the cutoff but posted after it is posterior", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    await charge(repos, card, 3_000, "2026-12-03T19:00:00Z", { postedDate: { year: 2026, month: 12, day: 8 } });
    await charge(repos, card, 500, "2026-12-03T19:00:00Z");
    assert.equal((await load(repos, [card]))?.get(card.id)?.chargesAfterInCents, 3_000);
});

void test("R2 R10: a new installment charged on the cutoff day is posterior and a historic one stays in the closed statement", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    await charge(repos, card, 2_500, "2026-12-06T19:00:00Z", { installmentPurchaseId: newId() });
    await charge(repos, card, 700, "2026-12-06T19:00:00Z");
    const historic = await charge(repos, card, 900, "2026-12-06T19:00:00Z", { installmentPurchaseId: newId() });
    await repos.movementRepository.save(billedAtCutOff(historic));
    assert.equal((await load(repos, [card]))?.get(card.id)?.chargesAfterInCents, 3_200);
});

void test("R9: a confirmed recurring charge counts with its effective date", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    await initialDebt(repos, card, 5_900);
    await seedMovement(repos, {
        accountId: card.id,
        cents: 5_900,
        date: "2026-12-04T19:00:00Z",
        postedDate: { year: 2026, month: 12, day: 9 },
        recurring: { paymentId: newId(), occurrenceDate: { year: 2026, month: 12, day: 4 } },
    });
    assert.equal((await load(repos, [card]))?.get(card.id)?.chargesAfterInCents, 5_900);
});

void test("R9: CLOSING keeps the cutoff day purchase in the closed statement", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6, cycle: PurchaseCycle.CLOSING });
    await charge(repos, card, 6_000, "2026-12-06T19:00:00Z");
    await charge(repos, card, 1_500, "2026-12-07T19:00:00Z");
    assert.equal((await load(repos, [card]))?.get(card.id)?.chargesAfterInCents, 1_500);
});

void test("R2: an opening debt without movements leaves the activity at zero", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    await initialDebt(repos, card, 50_000);
    assert.deepEqual((await load(repos, [card]))?.get(card.id), {
        chargesAfterInCents: 0,
        paymentsAfterInCents: 0,
        otherCreditsAfterInCents: 0,
    });
});

void test("R11: a band above the limit returns null instead of failing", async () => {
    const repos = world();
    const card = await newCard(repos, USER, { cutOffDay: 6 });
    for (const day of [8, 9, 10]) await charge(repos, card, 100, `2026-12-${String(day).padStart(2, "0")}T19:00:00Z`);
    assert.equal(await load(repos, [card], 2), null);
    assert.notEqual(await load(repos, [card], 3), null);
});
