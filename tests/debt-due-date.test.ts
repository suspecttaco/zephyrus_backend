import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCivilIso, type CivilDate } from "../src/domain/civil-date.js";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { PersonalDebt } from "../src/domain/entities/personal-debt.js";
import { AccountType, PersonalDebtCancelReason, PersonalDebtOrigin } from "../src/domain/enums.js";
import { BusinessConflictError } from "../src/domain/errors.js";
import type { Body, Reply } from "./support/entities-support.js";
import { DEBTS, withDebtWorld, type DebtWorld } from "./support/personal-debt-http.js";
import { HOUSEHOLD_DEBTS, withHouseholdDebtWorld } from "./support/household-debt-http.js";

const day = (iso: string): CivilDate => parseCivilIso(iso) ?? assert.fail(iso);
const AT = new Date("2026-12-01T10:00:00Z");
const clock = (iso: string) => {
    let current = new Date(iso);
    return { now: () => current, set: (next: string) => (current = new Date(next)) };
};
// 15 de diciembre en la zona por defecto (Ciudad de México).
const NOON = "2026-12-15T18:00:00Z";

const code = (reply: Reply): unknown => (reply.body.error as { code?: unknown } | undefined)?.code;
const fields = (reply: Reply): unknown[] =>
    ((reply.body.error as { details?: { field?: string }[] } | undefined)?.details ?? []).map((item) => item.field);

void test("N65 R12: la fecha solo se cambia en una deuda abierta", () => {
    const personal = PersonalDebt.create({
        id: randomUUID(),
        creditorUserId: randomUUID(),
        contactId: randomUUID(),
        concept: "Cena",
        amountInCents: 100,
        origin: PersonalDebtOrigin.MOVEMENT,
        movementId: randomUUID(),
        creditorAccountId: randomUUID(),
        date: AT,
    });
    assert.equal(personal.dueDate, null);
    assert.deepEqual(personal.withDueDate(day("2026-12-20"), AT).dueDate, day("2026-12-20"));
    for (const closed of [personal.applyCollection(100, AT), personal.cancel(PersonalDebtCancelReason.CREDITOR, AT)]) {
        assert.throws(() => closed.withDueDate(null, AT), BusinessConflictError);
    }
    const household = HouseholdDebt.create({
        id: randomUUID(),
        groupId: randomUUID(),
        expenseId: randomUUID(),
        creditorUserId: randomUUID(),
        debtorUserId: randomUUID(),
        createdBy: randomUUID(),
        concept: "Super",
        amountInCents: 100,
        dueDate: day("2026-12-20"),
    });
    assert.equal(household.dispute("no", AT).withDueDate(null, AT).dueDate, null);
    for (const closed of [household.applyCollection(100, AT), household.cancel(AT)]) {
        assert.throws(() => closed.withDueDate(null, AT), BusinessConflictError);
    }
});

async function personalBody(w: DebtWorld, extra: Body = {}): Promise<Body> {
    const accountId = await w.account(w.ana, AccountType.DEBIT, 10_000);
    return {
        contactId: await w.contact(w.ana, `Primo ${randomUUID()}`),
        concept: "Cena",
        amountInCents: 500,
        source: { type: "NEW_EXPENSE", accountId, spentInCents: 500, description: "Cena" },
        ...extra,
    };
}

void test("N65 R11: alta personal con fecha de hoy o posterior; pasada o mal formada, 400 sin efectos", async () => {
    const time = clock(NOON);
    await withDebtWorld(
        async (w) => {
            const past = await w.create(w.ana, await personalBody(w, { dueDate: "2026-12-14" }));
            assert.equal(past.status, 400);
            assert.deepEqual(fields(past), ["dueDate"]);
            for (const dueDate of ["2026-13-01", "15/12/2026", 5, null]) {
                assert.equal((await w.create(w.ana, await personalBody(w, { dueDate }))).status, 400, String(dueDate));
            }
            assert.equal((await w.list(w.ana)).body.total, 0);
            assert.equal((await w.ok(w.create(w.ana, await personalBody(w)))).dueDate, null);
            const today = await w.ok(w.create(w.ana, await personalBody(w, { dueDate: "2026-12-15" })));
            assert.equal(today.dueDate, "2026-12-15");
            assert.equal((await w.ok(w.get(w.ana, String(today.id)), 200)).dueDate, "2026-12-15");

            const body = await personalBody(w, { dueDate: "2026-12-16" });
            const key = { "Idempotency-Key": "vencimiento-0001" };
            const first = await w.ok(w.create(w.ana, body, key));
            time.set("2026-12-20T18:00:00Z");
            const replay = await w.create(w.ana, body, key);
            assert.equal(replay.status, 200);
            assert.equal(replay.body.id, first.id);
            assert.equal((await w.create(w.ana, { ...body, dueDate: "2026-12-30" }, key)).status, 409);
        },
        { now: time.now },
    );
});

void test("N65 R12, R13: solo el acreedor fija, cambia y quita la fecha de su deuda personal", async () => {
    const time = clock(NOON);
    await withDebtWorld(
        async (w, app) => {
            const id = String((await w.ok(w.create(w.ana, await personalBody(w)))).id);
            const patch = (who: Parameters<typeof w.get>[0], body: unknown, target = id) =>
                w.call("PATCH", `${DEBTS}/${target}/vencimiento`, who, body);
            assert.equal((await w.ok(patch(w.ana, { dueDate: "2026-12-20" }), 200)).dueDate, "2026-12-20");
            assert.equal((await w.ok(patch(w.ana, { dueDate: "2026-12-22" }), 200)).dueDate, "2026-12-22");

            const missing = await patch(w.ana, { dueDate: null }, randomUUID());
            for (const reply of [
                missing,
                await patch(w.ana, { dueDate: null }, "nope"),
                await patch(w.beto, { dueDate: null }),
                await patch(w.admin, { dueDate: null }),
            ]) {
                assert.equal(reply.status, 404);
                assert.deepEqual(code(reply), code(missing));
            }
            assert.equal((await patch(w.lectorGlobal, { dueDate: null })).status, 403);
            assert.equal((await patch(undefined, { dueDate: null })).status, 401);
            for (const body of [{}, { dueDate: 5 }, { dueDate: "2026-12-14" }, { dueDate: null, extra: 1 }]) {
                assert.equal((await patch(w.ana, body)).status, 400, JSON.stringify(body));
            }
            const wrong = await w.call("GET", `${DEBTS}/${id}/vencimiento`, w.ana);
            assert.equal(wrong.status, 405);
            assert.equal(wrong.headers.get("allow"), "PATCH");
            assert.equal((await w.ok(w.get(w.ana, id), 200)).dueDate, "2026-12-22");

            const cleared = await patch(w.ana, { dueDate: null });
            assert.equal(cleared.status, 200);
            assert.equal(cleared.body.dueDate, null);
            assert.equal(cleared.headers.get("cache-control"), "no-store");

            const events = (await app.repos.eventRepository.readAfter(0, 1000))
                .map(({ event }) => event)
                .filter((event) => event.type === "personal_debt.due_date_changed");
            assert.deepEqual(
                events.map((event) => [event.before?.dueDate, event.after?.dueDate]),
                [
                    [null, "2026-12-20"],
                    ["2026-12-20", "2026-12-22"],
                    ["2026-12-22", null],
                ],
            );

            await w.ok(w.cancel(w.ana, id), 200);
            assert.equal((await patch(w.ana, { dueDate: "2026-12-20" })).status, 409);
            const settled = String((await w.ok(w.create(w.ana, await personalBody(w)))).id);
            await w.ok(w.collect(w.ana, settled, { amountInCents: 500 }));
            assert.equal((await patch(w.ana, { dueDate: null }, settled)).status, 409);
        },
        { now: time.now },
    );
});

void test("N65 R11, R12, R13: deudas del hogar; acreedor y gestor cambian la fecha y el resto no", async () => {
    const time = clock(NOON);
    await withHouseholdDebtWorld(
        async (w, app) => {
            assert.equal((await w.create(w.beto, w.newExpenseBody({ dueDate: "2026-12-14" }))).status, 400);
            assert.equal((await w.list(w.beto)).body.total, 0);
            assert.equal((await w.debt()).dueDate, null);
            const debt = await w.debt(w.beto, w.newExpenseBody({ dueDate: "2026-12-18" }));
            assert.equal(debt.dueDate, "2026-12-18");
            const id = String(debt.id);
            const patch = (who: Parameters<typeof w.get>[0], body: unknown, target = id) =>
                app.call("PATCH", `${HOUSEHOLD_DEBTS}/${target}/vencimiento`, who, body);
            const before = (await w.notices(w.carla)).length;

            const byCreditor = await patch(w.beto, { dueDate: "2026-12-20" });
            assert.equal(byCreditor.status, 200);
            assert.equal(byCreditor.body.dueDate, "2026-12-20");
            const byManager = await patch(w.ana, { dueDate: "2026-12-21" });
            assert.equal(byManager.status, 200);
            assert.equal(byManager.body.role, "manager");

            assert.equal((await patch(w.carla, { dueDate: null })).status, 403);
            assert.equal((await patch(w.ajeno, { dueDate: null })).status, 403);
            assert.equal((await patch(w.lector, { dueDate: null })).status, (await w.cancel(w.lector, id)).status);
            const hidden = await patch(w.dora, { dueDate: null });
            const missing = await patch(w.dora, { dueDate: null }, randomUUID());
            assert.equal(hidden.status, 404);
            assert.deepEqual(code(hidden), code(missing));
            assert.equal((await patch(w.beto, {})).status, 400);
            assert.equal((await patch(w.beto, { dueDate: "2026-12-01" })).status, 400);
            assert.equal((await app.call("POST", `${HOUSEHOLD_DEBTS}/${id}/vencimiento`, w.beto, {})).status, 405);
            assert.equal((await w.get(w.beto, id)).body.dueDate, "2026-12-21");
            assert.equal((await w.notices(w.carla)).length, before);

            assert.equal((await w.dispute(w.carla, id)).status, 200);
            assert.equal((await patch(w.beto, { dueDate: null })).body.dueDate, null);
            assert.equal((await w.resolve(w.beto, id, "CANCEL")).status, 200);
            assert.equal((await patch(w.beto, { dueDate: "2026-12-20" })).status, 409);

            const events = (await app.repos.eventRepository.readAfter(0, 1000)).filter(
                ({ event }) => event.type === "household_debt.due_date_changed",
            );
            assert.equal(events.length, 3);
            assert.ok(events.every(({ event }) => event.groupId === w.group.id));

            const body = w.newExpenseBody({ dueDate: "2026-12-16" });
            const key = { "Idempotency-Key": "vencimiento-hogar-0001" };
            const first = await w.create(w.beto, body, key);
            assert.equal(first.status, 201);
            time.set("2026-12-20T18:00:00Z");
            const replay = await w.create(w.beto, body, key);
            assert.equal(replay.status, 200);
            assert.equal(replay.body.id, first.body.id);
            assert.equal(replay.body.dueDate, "2026-12-16");
            assert.equal((await w.create(w.beto, { ...body, dueDate: "2026-12-30" }, key)).status, 409);
        },
        { now: time.now },
    );
});
