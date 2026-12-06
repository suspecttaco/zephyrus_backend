import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { loanSnapshot } from "../src/application/event-snapshots.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { LoanStatus, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, UnprocessableEntityError } from "../src/domain/errors.js";
import {
    ADMIN_ID,
    BORROWER_ID,
    GROUP_ID,
    LENDER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    loanWorld,
    type LoanWorldWraps,
} from "./support/loan-world.js";

async function untouched(world: Awaited<ReturnType<typeof loanWorld>>): Promise<void> {
    assert.deepEqual(await world.repos.loanRepository.findByGroup(GROUP_ID), []);
    assert.deepEqual(await world.rows(), []);
    assert.deepEqual(await world.events(), []);
}

void test("R1, R5, R14: registrar guarda el prestamo, aplica el delta y emite el evento en ese orden y el evento al final", async () => {
    const calls: string[] = [];
    const world = await loanWorld({
        loans: (inner) =>
            around(inner, {
                save: (target, loan) => {
                    calls.push("loan.save");
                    return target.save(loan);
                },
            }),
        balances: (inner) =>
            around(inner, {
                lockGroup: (target, groupId) => {
                    calls.push("lock");
                    return target.lockGroup(groupId);
                },
                applyDeltas: (target, groupId, deltas) => {
                    calls.push("applyDeltas");
                    return target.applyDeltas(groupId, deltas);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    calls.push("event");
                    return target.append(event);
                },
            }),
    });
    const loan = await world.create(ctx(LENDER_ID));
    assert.deepEqual(calls, ["lock", "loan.save", "applyDeltas", "event"]);
    assert.equal(loan.currentStatus, LoanStatus.ACTIVE);
    assert.equal(loan.remainingBalance.amountInCents, 10000);
    assert.equal(loan.createdBy, LENDER_ID);
    assert.equal((await world.repos.loanRepository.findById(loan.id))?.id, loan.id);

    assert.equal(await world.net(LENDER_ID), 10000);
    assert.equal(await world.net(BORROWER_ID), -10000);

    const [event] = await world.events();
    assert.equal(event.event.type, DomainEventType.LOAN_REGISTERED);
    assert.equal(event.event.aggregateId, loan.id);
    assert.equal(event.event.groupId, GROUP_ID);
    assert.equal(event.event.actorId, LENDER_ID);
    assert.deepEqual(event.event.after, loanSnapshot(loan));
    assert.deepEqual(event.event.payload, {
        amountInCents: 10000,
        lenderId: LENDER_ID,
        borrowerId: BORROWER_ID,
    });
});

void test("R4: el prestatario, el prestamista, el administrador del hogar y el global pueden registrar", async () => {
    const world = await loanWorld();
    assert.ok(await world.create(ctx(BORROWER_ID)));
    assert.ok(await world.create(ctx(LENDER_ID)));
    assert.ok(await world.create(ctx(ADMIN_ID), { lenderId: LENDER_ID, borrowerId: READER_ID }));
    const loan = await world.create(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN));
    assert.equal(loan.createdBy, OUTSIDER_ID);
});

void test("R4: un lector y un ajeno reciben ForbiddenError sin escrituras, exista o no el hogar", async () => {
    const world = await loanWorld();
    await assert.rejects(
        world.create(ctx(READER_ID), { lenderId: READER_ID, borrowerId: BORROWER_ID }),
        ForbiddenError,
    );
    await assert.rejects(world.create(ctx(OUTSIDER_ID)), ForbiddenError);
    await assert.rejects(world.create(ctx(OUTSIDER_ID), { groupId: randomUUID() }), ForbiddenError);
    await untouched(world);
});

void test("R4: un miembro que no es parte del prestamo recibe ForbiddenError sin escrituras", async () => {
    const world = await loanWorld();
    await assert.rejects(world.create(ctx(LENDER_ID), { lenderId: BORROWER_ID, borrowerId: ADMIN_ID }), ForbiddenError);
    await untouched(world);
});

void test("R2: la misma persona en mayusculas y minusculas es 422 con cero escrituras", async () => {
    const world = await loanWorld();
    for (const borrowerId of [LENDER_ID, LENDER_ID.toUpperCase()]) {
        await assert.rejects(world.create(ctx(LENDER_ID), { borrowerId }), UnprocessableEntityError);
    }
    await untouched(world);
});

void test("R4: hogar inexistente y prestamista o prestatario no miembros son 422", async () => {
    const world = await loanWorld();
    await assert.rejects(
        world.create(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), { groupId: randomUUID() }),
        UnprocessableEntityError,
    );
    await assert.rejects(
        world.create(ctx(ADMIN_ID), { lenderId: OUTSIDER_ID, borrowerId: BORROWER_ID }),
        UnprocessableEntityError,
    );
    await assert.rejects(
        world.create(ctx(ADMIN_ID), { lenderId: LENDER_ID, borrowerId: OUTSIDER_ID }),
        UnprocessableEntityError,
    );
    await untouched(world);
});

void test("R5: si falla el guardado del prestamo, el delta o el evento se revierte todo y sale el error original", async () => {
    const injected = new Error("falla inyectada");
    const stages: Record<string, LoanWorldWraps> = {
        loans: { loans: (inner) => around(inner, { save: () => Promise.reject(injected) }) },
        balances: { balances: (inner) => around(inner, { applyDeltas: () => Promise.reject(injected) }) },
        events: { events: (inner) => around(inner, { append: () => Promise.reject(injected) }) },
    };
    for (const [name, wraps] of Object.entries(stages)) {
        const world = await loanWorld(wraps);
        await assert.rejects(world.create(ctx(LENDER_ID)), injected, name);
        await untouched(world);
    }
});

void test("R14: loanSnapshot solo contiene la lista blanca de campos", async () => {
    const world = await loanWorld();
    const loan = await world.create(ctx(LENDER_ID));
    assert.deepEqual(Object.keys(loanSnapshot(loan)).sort(), [
        "amountInCents",
        "borrowerId",
        "createdAt",
        "createdBy",
        "date",
        "description",
        "groupId",
        "id",
        "lenderId",
        "remainingInCents",
        "settledAt",
        "settledBy",
        "status",
        "updatedAt",
    ]);
});
