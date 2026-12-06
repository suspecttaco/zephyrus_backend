import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LoanStatus } from "../../src/domain/enums.js";
import { BusinessConflictError, InvalidLoanError } from "../../src/domain/errors.js";
import { ADMIN_ID, BORROWER_ID, GROUP_ID, LENDER_ID, ctx } from "../support/loan-world.js";
import type { loanWorldOn } from "../support/loan-world.js";

export type LoanWorld = Awaited<ReturnType<typeof loanWorldOn>>;

export interface LoanConcurrencyBackend {
    world: LoanWorld;
    dispose(): Promise<void>;
}

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// Un conflicto de negocio (409) y nunca un error de persistencia: la serializacion debe venir del bloqueo del hogar.
const isConflict = (error: unknown): boolean =>
    error instanceof BusinessConflictError || error instanceof InvalidLoanError;

// Los escenarios solo afirman invariantes que no dependen del orden de llegada.
export function defineLoanConcurrencyScenarios(label: string, start: () => Promise<LoanConcurrencyBackend>): void {
    void describe(`loan concurrency: ${label}`, () => {
        async function withWorld(body: (world: LoanWorld) => Promise<void>): Promise<void> {
            const backend = await start();
            try {
                await body(backend.world);
            } finally {
                await backend.dispose();
            }
        }

        const liquidate = (world: LoanWorld, loanId: string) =>
            world.liquidate.execute({ context: ctx(LENDER_ID), loanId });
        const pay = (world: LoanWorld, loanId: string, amountInCents: number) =>
            world.pay.execute({ context: ctx(BORROWER_ID), loanId, amountInCents });

        async function paymentTotal(world: LoanWorld, loanId: string): Promise<number> {
            const payments = await world.repos.loanPaymentRepository.findByLoan(loanId);
            return payments.reduce((sum, payment) => sum + payment.amount.amountInCents, 0);
        }

        void test("R7: ocho liquidaciones simultaneas dan un exito y siete conflictos y el par se revierte una sola vez", () =>
            withWorld(async (world) => {
                const loan = await world.create(ctx(LENDER_ID), { amountInCents: 10000 });
                const results = await Promise.allSettled(Array.from({ length: 8 }, () => liquidate(world, loan.id)));
                assert.equal(fulfilled(results).length, 1);
                const failures = rejected(results);
                assert.equal(failures.length, 7);
                assert.ok(failures.every(isConflict));
                assert.equal(await world.net(LENDER_ID), 0);
                assert.equal(await world.net(BORROWER_ID), 0);
                assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 1);
            }));

        void test("R25: dos abonos de 100 sobre un saldo de 100 dan un 201 y un 409", () =>
            withWorld(async (world) => {
                const loan = await world.create(ctx(LENDER_ID), { amountInCents: 100 });
                const results = await Promise.allSettled([pay(world, loan.id, 100), pay(world, loan.id, 100)]);
                assert.equal(fulfilled(results).length, 1);
                assert.ok(rejected(results).every(isConflict));
                assert.equal(await world.net(LENDER_ID), 0);
                assert.equal(await paymentTotal(world, loan.id), 100);
            }));

        void test("R25: dos abonos de 40 sobre 100 se aplican ambos y dejan 20", () =>
            withWorld(async (world) => {
                const loan = await world.create(ctx(LENDER_ID), { amountInCents: 100 });
                const results = await Promise.allSettled([pay(world, loan.id, 40), pay(world, loan.id, 40)]);
                assert.equal(fulfilled(results).length, 2);
                assert.equal((await world.repos.loanRepository.findById(loan.id))?.remainingBalance.amountInCents, 20);
                assert.equal(await world.net(LENDER_ID), 20);
            }));

        void test("R25: abonos que juntos exceden aceptan solo los que caben y el saldo cruzado es exacto", () =>
            withWorld(async (world) => {
                const loan = await world.create(ctx(LENDER_ID), { amountInCents: 100 });
                const results = await Promise.allSettled(Array.from({ length: 5 }, () => pay(world, loan.id, 30)));
                assert.equal(fulfilled(results).length, 3);
                assert.ok(rejected(results).every(isConflict));
                const stored = await world.repos.loanRepository.findById(loan.id);
                assert.ok(stored);
                assert.equal(stored.remainingBalance.amountInCents, 10);
                assert.equal(stored.currentStatus, LoanStatus.ACTIVE);
                assert.equal(await paymentTotal(world, loan.id), 90);
                assert.equal(await world.net(LENDER_ID), 10);
            }));

        void test("R25: un abono y una liquidacion simultaneos nunca revierten mas que el monto", () =>
            withWorld(async (world) => {
                const loan = await world.create(ctx(LENDER_ID), { amountInCents: 100 });
                const results = await Promise.allSettled([pay(world, loan.id, 40), liquidate(world, loan.id)]);
                assert.ok(fulfilled<unknown>(results).length >= 1);
                assert.ok(rejected(results).every(isConflict));
                const stored = await world.repos.loanRepository.findById(loan.id);
                assert.equal(stored?.currentStatus, LoanStatus.PAID);
                assert.equal(await paymentTotal(world, loan.id), 100);
                assert.equal(await world.net(LENDER_ID), 0);
            }));

        void test("R5: diez altas simultaneas suman exactamente su monto en el saldo cruzado", () =>
            withWorld(async (world) => {
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, () => world.create(ctx(LENDER_ID), { amountInCents: 250 })),
                );
                assert.equal(fulfilled(results).length, 10);
                assert.equal(await world.net(LENDER_ID), 2500);
                assert.equal((await world.repos.loanRepository.findByGroup(GROUP_ID)).length, 10);
            }));

        void test("R5, R25: altas, abonos y liquidaciones de varios prestamos a la vez dejan el saldo exacto", () =>
            withWorld(async (world) => {
                const first = await world.create(ctx(LENDER_ID), { amountInCents: 1000 });
                const second = await world.create(ctx(LENDER_ID), { amountInCents: 2000 });
                const results = await Promise.allSettled([
                    pay(world, first.id, 300),
                    liquidate(world, second.id),
                    world.create(ctx(LENDER_ID), { amountInCents: 500 }),
                    pay(world, first.id, 200),
                    world.create(ctx(BORROWER_ID), {
                        lenderId: BORROWER_ID,
                        borrowerId: LENDER_ID,
                        amountInCents: 100,
                    }),
                ]);
                assert.equal(fulfilled<unknown>(results).length, 5);
                assert.equal(await world.net(LENDER_ID), 500 + 500 - 100);
            }));

        void test("R15: una baja y un alta de prestamo simultaneas no dejan un prestamo pendiente con un miembro fuera", () =>
            withWorld(async (world) => {
                for (let round = 0; round < 3; round += 1) {
                    const results = await Promise.allSettled([
                        world.removeMember.execute({ context: ctx(ADMIN_ID), groupId: GROUP_ID, userId: BORROWER_ID }),
                        world.create(ctx(LENDER_ID), { amountInCents: 100 }),
                    ]);
                    const members = await world.repos.groupMembershipRepository.findByGroup(GROUP_ID);
                    const borrowerIn = members.some((member) => member.userId === BORROWER_ID);
                    const pending = (await world.repos.loanRepository.findByGroup(GROUP_ID)).filter(
                        (loan) => loan.currentStatus === LoanStatus.ACTIVE,
                    );
                    assert.ok(borrowerIn || pending.length === 0, `ronda ${String(round)}`);
                    assert.ok(rejected(results).every(isConflict) || !borrowerIn);
                    if (!borrowerIn) return;
                }
            }));
    });
}
