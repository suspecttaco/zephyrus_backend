import { test } from "node:test";
import assert from "node:assert/strict";
import { Notification } from "../src/domain/entities/notification.js";
import { NotificationType } from "../src/domain/enums.js";
import { DomainValidationError } from "../src/domain/errors.js";
import { householdDebtMessage } from "../src/domain/notification-message.js";
import type { Body } from "./support/entities-support.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import type { HouseholdDebtWorld } from "./support/household-debt-http.js";

const typesOf = async (w: HouseholdDebtWorld, who: Parameters<HouseholdDebtWorld["notices"]>[0]): Promise<string[]> =>
    (await w.notices(who)).map((row: Body) => String(row.type)).sort();

void test("R19: cada hecho avisa a la contraparte del actor y nunca al actor ni a un tercero", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        assert.deepEqual(await typesOf(w, w.carla), ["HOUSEHOLD_DEBT_CREATED"]);
        assert.deepEqual(await typesOf(w, w.beto), []);

        await w.collect(w.beto, id, 1_000);
        await w.dispute(w.carla, id);
        assert.deepEqual(await typesOf(w, w.beto), ["HOUSEHOLD_DEBT_DISPUTED"]);
        await w.withdraw(w.carla, id);
        await w.dispute(w.carla, id);
        assert.deepEqual(await typesOf(w, w.beto), [
            "HOUSEHOLD_DEBT_DISPUTED",
            "HOUSEHOLD_DEBT_DISPUTED",
            "HOUSEHOLD_DEBT_DISPUTE_WITHDRAWN",
        ]);
        await w.resolve(w.beto, id, "KEEP");
        await w.collect(w.beto, id, 2_000);
        assert.deepEqual(await typesOf(w, w.carla), [
            "HOUSEHOLD_DEBT_COLLECTED",
            "HOUSEHOLD_DEBT_COLLECTED",
            "HOUSEHOLD_DEBT_CREATED",
            "HOUSEHOLD_DEBT_DISPUTE_RESOLVED",
            "HOUSEHOLD_DEBT_SETTLED",
        ]);
        for (const who of [w.dora, w.lector, w.ana, w.ajeno]) assert.deepEqual(await w.notices(who), []);
    });
});

void test("R19: si un gestor actua por el acreedor se avisa a las dos partes y no al gestor", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        await w.cancel(w.ana, id);
        assert.deepEqual(await typesOf(w, w.beto), ["HOUSEHOLD_DEBT_CANCELLED"]);
        assert.deepEqual(await typesOf(w, w.carla), ["HOUSEHOLD_DEBT_CANCELLED", "HOUSEHOLD_DEBT_CREATED"]);
        assert.deepEqual(await w.notices(w.ana), []);
    });
});

void test("R19: el aviso lleva la contraparte y el monto sin concepto, notas ni motivo; la bandeja del usuario no filtra otros campos", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt(w.beto, w.newExpenseBody({ concept: "reservado", notes: "privadas" }));
        await w.dispute(w.carla, String(debt.id), "motivo-reservado");
        const forDebtor = (await w.notices(w.carla))[0];
        const forCreditor = (await w.notices(w.beto))[0];
        assert.match(String(forDebtor.message), /\$30\.00/);
        assert.match(String(forCreditor.message), /\$30\.00/);
        for (const row of [forDebtor, forCreditor]) {
            assert.doesNotMatch(JSON.stringify(row), /reservado|privadas/);
            assert.equal(row.householdDebtId, debt.id);
            assert.equal(row.groupId, w.group.id);
            assert.equal(row.read, false);
        }
        assert.equal(forDebtor.actorUserId, w.beto.user.id);
        assert.equal(forCreditor.actorUserId, w.carla.user.id);
    });
});

void test("R19: una repeticion idempotente no duplica el aviso", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const headers = { "Idempotency-Key": "aviso-clave-001" };
        const first = await w.create(w.beto, w.newExpenseBody(), headers);
        await w.create(w.beto, w.newExpenseBody(), headers);
        const id = String(first.body.id);
        await w.collect(w.beto, id, 500, { "Idempotency-Key": "aviso-cobro-001" });
        await w.collect(w.beto, id, 500, { "Idempotency-Key": "aviso-cobro-001" });
        assert.deepEqual(await typesOf(w, w.carla), ["HOUSEHOLD_DEBT_COLLECTED", "HOUSEHOLD_DEBT_CREATED"]);
    });
});

void test("R19: un hecho rechazado no deja aviso", async () => {
    await withHouseholdDebtWorld(async (w) => {
        const id = String((await w.debt()).id);
        await w.collect(w.beto, id, 99_999);
        await w.collect(w.carla, id, 1);
        await w.dispute(w.beto, id);
        await w.resolve(w.beto, id, "KEEP");
        assert.deepEqual(await typesOf(w, w.carla), ["HOUSEHOLD_DEBT_CREATED"]);
        assert.deepEqual(await typesOf(w, w.beto), []);
    });
});

void test("R19: el mensaje usa nombre y monto, recorta nombres largos a 500 caracteres y exige un origen coherente", () => {
    const message = householdDebtMessage(NotificationType.HOUSEHOLD_DEBT_COLLECTED, "Ana", 12_550);
    assert.match(message, /Ana/);
    assert.match(message, /\$125\.50/);
    const long = householdDebtMessage(NotificationType.HOUSEHOLD_DEBT_CREATED, "n".repeat(1_000), 100);
    assert.ok(long.length <= 500);
    assert.match(long, /…/);
    const base = {
        id: "n1",
        userId: "u1",
        type: NotificationType.HOUSEHOLD_DEBT_CREATED,
        householdDebtId: "d1",
        groupId: "g1",
        actorUserId: "u2",
        originKey: "created",
        amountInCents: 100,
        message: "Hola",
    } as const;
    assert.equal(Notification.createForHouseholdDebt(base).householdDebtId, "d1");
    assert.throws(() => Notification.createForHouseholdDebt({ ...base, originKey: "" }), DomainValidationError);
    assert.throws(
        () => Notification.createForHouseholdDebt({ ...base, type: NotificationType.SETTLEMENT_CREATED as never }),
        DomainValidationError,
    );
});
