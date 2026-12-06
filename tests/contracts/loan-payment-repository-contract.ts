import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Loan } from "../../src/domain/entities/loan.js";
import { Group } from "../../src/domain/entities/group.js";
import { LoanPayment } from "../../src/domain/entities/loan-payment.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

function newLoan(amountInCents: number): Loan {
    return Loan.create({
        id: randomUUID(),
        groupId: DEMO_GROUP_ID,
        lenderId: DEMO_USER_ID,
        borrowerId: OTHER_USER_ID,
        loanedAmountInCents: amountInCents,
        description: "prestamo",
        now: at(0),
    });
}

export function defineLoanPaymentRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`loan payment repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function loanWithPayments(
            repos: ContractRepositories,
            amounts: readonly number[],
        ): Promise<{ loan: Loan; payments: LoanPayment[] }> {
            const loan = newLoan(100000);
            await repos.loanRepository.save(loan);
            const payments: LoanPayment[] = [];
            let remaining = 100000;
            for (const [index, amount] of amounts.entries()) {
                remaining -= amount;
                const payment = LoanPayment.create({
                    id: randomUUID(),
                    loanId: loan.id,
                    groupId: loan.groupId,
                    amountInCents: amount,
                    paidBy: OTHER_USER_ID,
                    remainingAfterInCents: remaining,
                    now: at(index),
                });
                await repos.loanPaymentRepository.save(payment);
                payments.push(payment);
            }
            return { loan, payments };
        }

        void test("R26: save y search conservan todos los campos del abono", () =>
            withRepos(async (repos) => {
                const { loan, payments } = await loanWithPayments(repos, [4000]);
                const page = await repos.loanPaymentRepository.search({ ...PAGE, loanId: loan.id });
                assert.equal(page.total, 1);
                const [stored] = page.items;
                assert.equal(stored.id, payments[0].id);
                assert.equal(stored.loanId, loan.id);
                assert.equal(stored.groupId, loan.groupId);
                assert.equal(stored.amount.amountInCents, 4000);
                assert.equal(stored.paidBy, OTHER_USER_ID);
                assert.equal(stored.remainingAfter.amountInCents, 96000);
                assert.equal(stored.createdAt.getTime(), at(0).getTime());
            }));

        void test("R26: search ordena por fecha y monto y desempata de forma estable", () =>
            withRepos(async (repos) => {
                const { loan, payments } = await loanWithPayments(repos, [300, 100, 300, 200]);
                const ids = async (query: Partial<Parameters<typeof repos.loanPaymentRepository.search>[0]>) =>
                    (await repos.loanPaymentRepository.search({ ...PAGE, loanId: loan.id, ...query })).items.map(
                        (payment) => payment.id,
                    );
                assert.deepEqual(await ids({}), [payments[3].id, payments[2].id, payments[1].id, payments[0].id]);
                assert.deepEqual(
                    await ids({ sortBy: "createdAt", order: "asc" }),
                    payments.map((payment) => payment.id),
                );
                assert.deepEqual(await ids({ sortBy: "amountInCents", order: "desc" }), [
                    payments[2].id,
                    payments[0].id,
                    payments[3].id,
                    payments[1].id,
                ]);
                const second = await repos.loanPaymentRepository.search({
                    page: 2,
                    limit: 3,
                    loanId: loan.id,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((payment) => payment.id),
                    [payments[3].id],
                );
            }));

        void test("R26: los abonos de un prestamo no aparecen en otro y findByLoan los devuelve en orden", () =>
            withRepos(async (repos) => {
                const first = await loanWithPayments(repos, [100, 200]);
                const second = await loanWithPayments(repos, [500]);
                const found = await repos.loanPaymentRepository.findByLoan(first.loan.id);
                assert.deepEqual(
                    found.map((payment) => payment.id),
                    first.payments.map((payment) => payment.id),
                );
                const page = await repos.loanPaymentRepository.search({ ...PAGE, loanId: second.loan.id });
                assert.deepEqual(
                    page.items.map((payment) => payment.id),
                    [second.payments[0].id],
                );
                assert.equal((await repos.loanPaymentRepository.findByLoan(NOT_A_UUID)).length, 0);
                const none = await repos.loanPaymentRepository.search({ ...PAGE, loanId: NOT_A_UUID });
                assert.deepEqual(none, { items: [], total: 0 });
            }));

        void test("R20: findByGroup devuelve los abonos del hogar de todos sus prestamos, en orden de creacion y sin los de otro hogar", () =>
            withRepos(async (repos) => {
                const first = await loanWithPayments(repos, [100, 200]);
                const second = await loanWithPayments(repos, [500]);
                const otherGroup = Group.restore({
                    id: randomUUID(),
                    name: "Otro",
                    description: null,
                    createdBy: DEMO_USER_ID,
                    createdAt: at(0),
                    updatedAt: at(0),
                    deletedAt: null,
                });
                await repos.groupRepository.save(otherGroup);
                const foreignLoan = Loan.create({
                    id: randomUUID(),
                    groupId: otherGroup.id,
                    lenderId: DEMO_USER_ID,
                    borrowerId: OTHER_USER_ID,
                    loanedAmountInCents: 9_000,
                    description: "ajeno",
                    now: at(0),
                });
                await repos.loanRepository.save(foreignLoan);
                await repos.loanPaymentRepository.save(
                    LoanPayment.create({
                        id: randomUUID(),
                        loanId: foreignLoan.id,
                        groupId: otherGroup.id,
                        amountInCents: 900,
                        paidBy: OTHER_USER_ID,
                        remainingAfterInCents: 8_100,
                        now: at(9),
                    }),
                );

                const found = await repos.loanPaymentRepository.findByGroup(DEMO_GROUP_ID);
                const expected = [...first.payments, ...second.payments].sort(
                    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1),
                );
                assert.deepEqual(
                    found.map((payment) => payment.id),
                    expected.map((payment) => payment.id),
                );
                assert.equal(found.length, 3);
                assert.equal((await repos.loanPaymentRepository.findByGroup(otherGroup.id)).length, 1);
                assert.deepEqual(await repos.loanPaymentRepository.findByGroup(NOT_A_UUID), []);
                assert.deepEqual(await repos.loanPaymentRepository.findByGroup(randomUUID()), []);
            }));
    });
}
