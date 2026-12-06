import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementPayment } from "../src/domain/entities/settlement-payment.js";
import { SettlementTransition } from "../src/domain/entities/settlement-transition.js";
import { SettlementStatus } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    DomainValidationError,
    InvalidSettlementTransitionError,
} from "../src/domain/errors.js";
import { actorsFor, allowedTransitions, assertTransition } from "../src/domain/settlement-state-machine.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;
const ALL = Object.values(SettlementStatus);

const VALID: [SettlementStatus, SettlementStatus, string][] = [
    [CALCULATED_PENDING, NOTIFIED, "creditor"],
    [CALCULATED_PENDING, CANCELLED, "creditor"],
    [NOTIFIED, PAID_UNDER_REVIEW, "debtor"],
    [NOTIFIED, CANCELLED, "creditor"],
    [PAID_UNDER_REVIEW, CALCULATED_PENDING, "creditor"],
    [PAID_UNDER_REVIEW, VERIFIED_SETTLED, "creditor"],
    [PAID_UNDER_REVIEW, CANCELLED, "creditor"],
];

const settlement = () =>
    SettlementPayment.create({ id: "s1", groupId: "g1", fromUserId: "u1", toUserId: "u2", amountInCents: 500 });

function inState(target: SettlementStatus): SettlementPayment {
    const path: Record<SettlementStatus, SettlementStatus[]> = {
        [CALCULATED_PENDING]: [],
        [NOTIFIED]: [NOTIFIED],
        [PAID_UNDER_REVIEW]: [NOTIFIED, PAID_UNDER_REVIEW],
        [VERIFIED_SETTLED]: [NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED],
        [CANCELLED]: [CANCELLED],
    };
    return path[target].reduce((current, next) => current.transitionTo(next, new Date()), settlement());
}

void test("R1: de los 25 pares (de, a) exactamente 7 son validos y los 18 restantes lanzan InvalidSettlementTransitionError", () => {
    let valid = 0;
    let invalid = 0;
    for (const from of ALL) {
        for (const to of ALL) {
            const isValid = VALID.some(([a, b]) => a === from && b === to);
            if (isValid) {
                valid += 1;
                assert.doesNotThrow(() => {
                    assertTransition(from, to);
                }, `${from} -> ${to}`);
                assert.equal(inState(from).transitionTo(to, new Date()).status, to, `${from} -> ${to}`);
            } else {
                invalid += 1;
                assert.throws(
                    () => {
                        assertTransition(from, to);
                    },
                    InvalidSettlementTransitionError,
                    `${from} -> ${to}`,
                );
                assert.throws(() => inState(from).transitionTo(to, new Date()), InvalidSettlementTransitionError);
            }
        }
    }
    assert.equal(valid, 7);
    assert.equal(invalid, 18);
});

void test("R1: actorsFor devuelve el actor de cada celda valida y null en las invalidas", () => {
    for (const [from, to, actor] of VALID) assert.deepEqual(actorsFor(from, to), [actor], `${from} -> ${to}`);
    assert.equal(actorsFor(CALCULATED_PENDING, PAID_UNDER_REVIEW), null);
    assert.equal(actorsFor(NOTIFIED, CALCULATED_PENDING), null);
    assert.equal(actorsFor(VERIFIED_SETTLED, CANCELLED), null);
    assert.equal(actorsFor(CANCELLED, CALCULATED_PENDING), null);
});

void test("R1: los estados terminales no tienen salida y InvalidSettlementTransitionError es un conflicto de negocio", () => {
    assert.deepEqual(allowedTransitions(VERIFIED_SETTLED), []);
    assert.deepEqual(allowedTransitions(CANCELLED), []);
    assert.deepEqual(allowedTransitions(PAID_UNDER_REVIEW), [CALCULATED_PENDING, VERIFIED_SETTLED, CANCELLED]);
    assert.ok(new InvalidSettlementTransitionError("x") instanceof BusinessConflictError);
});

void test("R1: PAID_UNDER_REVIEW fija paidAt y VERIFIED_SETTLED fija verifiedAt conservando paidAt", () => {
    const paidAt = new Date("2030-01-01T10:00:00.000Z");
    const verifiedAt = new Date("2030-01-02T10:00:00.000Z");
    const notified = settlement().transitionTo(NOTIFIED, paidAt);
    assert.equal(notified.paidAt, null);
    assert.equal(notified.verifiedAt, null);
    const paid = notified.transitionTo(PAID_UNDER_REVIEW, paidAt);
    assert.equal(paid.paidAt?.getTime(), paidAt.getTime());
    assert.equal(paid.verifiedAt, null);
    const verified = paid.transitionTo(VERIFIED_SETTLED, verifiedAt);
    assert.equal(verified.paidAt?.getTime(), paidAt.getTime());
    assert.equal(verified.verifiedAt?.getTime(), verifiedAt.getTime());
});

void test("R1: el rechazo PAID_UNDER_REVIEW -> CALCULATED_PENDING limpia paidAt y verifiedAt", () => {
    const rejected = inState(PAID_UNDER_REVIEW).transitionTo(CALCULATED_PENDING, new Date());
    assert.equal(rejected.status, CALCULATED_PENDING);
    assert.equal(rejected.paidAt, null);
    assert.equal(rejected.verifiedAt, null);
});

void test("R1: anular conserva paidAt como rastro y deja verifiedAt en null", () => {
    const paid = inState(PAID_UNDER_REVIEW);
    const cancelled = paid.transitionTo(CANCELLED, new Date());
    assert.equal(cancelled.paidAt?.getTime(), paid.paidAt?.getTime());
    assert.equal(cancelled.verifiedAt, null);
    assert.equal(inState(CALCULATED_PENDING).transitionTo(CANCELLED, new Date()).paidAt, null);
});

void test("R1: transitionTo no muta la liquidacion original ni viola la verificacion posterior al pago", () => {
    const original = inState(PAID_UNDER_REVIEW);
    original.transitionTo(VERIFIED_SETTLED, new Date());
    assert.equal(original.status, PAID_UNDER_REVIEW);
    assert.equal(original.verifiedAt, null);
    for (const [from, to] of VALID) {
        const next = inState(from).transitionTo(to, new Date());
        if (next.verifiedAt !== null) assert.notEqual(next.paidAt, null, `${from} -> ${to}`);
    }
});

const entry = (overrides: Record<string, unknown> = {}) => ({
    id: "h1",
    settlementId: "s1",
    fromStatus: CALCULATED_PENDING,
    toStatus: NOTIFIED,
    actorUserId: "u2",
    ...overrides,
});

void test("R10: SettlementTransition.create normaliza la nota y fija el instante", () => {
    const created = SettlementTransition.create(entry({ notes: "  listo  " }));
    assert.equal(created.notes, "listo");
    assert.equal(created.fromStatus, CALCULATED_PENDING);
    assert.equal(created.toStatus, NOTIFIED);
    assert.ok(created.createdAt instanceof Date);
    assert.equal(SettlementTransition.create(entry({ notes: "   " })).notes, null);
    assert.equal(SettlementTransition.create(entry()).notes, null);
});

void test("R10: SettlementTransition acepta fromStatus null solo como entrada de creacion", () => {
    const created = SettlementTransition.create(entry({ fromStatus: null, toStatus: CALCULATED_PENDING }));
    assert.equal(created.fromStatus, null);
});

void test("R10: SettlementTransition rechaza mismo estado, estado desconocido, autor vacio y fecha invalida", () => {
    assert.throws(() => SettlementTransition.create(entry({ toStatus: CALCULATED_PENDING })), DomainValidationError);
    assert.throws(() => SettlementTransition.create(entry({ toStatus: "CONFIRMADO" })), DomainValidationError);
    assert.throws(() => SettlementTransition.create(entry({ fromStatus: "CONFIRMADO" })), DomainValidationError);
    assert.throws(() => SettlementTransition.create(entry({ actorUserId: " " })), DomainValidationError);
    assert.throws(
        () =>
            SettlementTransition.restore({
                ...SettlementTransition.create(entry()).toProps(),
                createdAt: new Date("x"),
            }),
        DomainValidationError,
    );
});

void test("R10: restore devuelve una entrada con las mismas propiedades", () => {
    const created = SettlementTransition.create(entry({ notes: "ok" }));
    assert.deepEqual(SettlementTransition.restore(created.toProps()).toProps(), created.toProps());
});
