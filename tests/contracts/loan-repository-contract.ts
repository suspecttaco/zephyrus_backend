import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "../../src/domain/entities/group.js";
import { Loan } from "../../src/domain/entities/loan.js";
import { LoanStatus } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

function newLoan(
    overrides: Partial<{
        id: string;
        groupId: string;
        lenderId: string;
        borrowerId: string;
        amountInCents: number;
        description: string;
        minute: number;
    }> = {},
): Loan {
    return Loan.create({
        id: overrides.id ?? randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        lenderId: overrides.lenderId ?? DEMO_USER_ID,
        borrowerId: overrides.borrowerId ?? OTHER_USER_ID,
        loanedAmountInCents: overrides.amountInCents ?? 10000,
        description: overrides.description ?? "prestamo",
        createdBy: overrides.lenderId ?? DEMO_USER_ID,
        now: at(overrides.minute ?? 0),
    });
}

export function defineLoanRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`loan repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function otherGroup(repos: ContractRepositories): Promise<string> {
            const id = randomUUID();
            await repos.groupRepository.save(
                Group.restore({
                    id,
                    name: "Otro hogar",
                    description: null,
                    createdBy: DEMO_USER_ID,
                    createdAt: at(0),
                    updatedAt: at(0),
                    deletedAt: null,
                }),
            );
            return id;
        }

        void test("R11: save y findById conservan todos los campos de un prestamo activo", () =>
            withRepos(async (repos) => {
                const loan = newLoan({ description: `O'Brien "x" ñ 日本 '); DROP TABLE prestamos;--` });
                await repos.loanRepository.save(loan);
                const found = await repos.loanRepository.findById(loan.id);
                assert.deepEqual(found?.toProps(), loan.toProps());
                assert.equal((await repos.loanRepository.findById(loan.id.toUpperCase()))?.id, loan.id);
            }));

        void test("R11: un id inexistente o mal formado devuelve null", () =>
            withRepos(async (repos) => {
                assert.equal(await repos.loanRepository.findById(randomUUID()), null);
                assert.equal(await repos.loanRepository.findById(NOT_A_UUID), null);
                assert.deepEqual(await repos.loanRepository.findByGroup(NOT_A_UUID), []);
                const page = await repos.loanRepository.search({ ...PAGE, groupId: NOT_A_UUID });
                assert.deepEqual(page, { items: [], total: 0 });
            }));

        void test("R11: save repetido actualiza solo saldo, estado y liquidacion", () =>
            withRepos(async (repos) => {
                const loan = newLoan();
                await repos.loanRepository.save(loan);
                const stored = await repos.loanRepository.findById(loan.id);
                assert.ok(stored);
                stored.applyPayment(Money.fromCents(2500), { userId: OTHER_USER_ID, at: at(5) });
                await repos.loanRepository.save(stored);
                const partial = await repos.loanRepository.findById(loan.id);
                assert.ok(partial);
                assert.equal(partial.remainingBalance.amountInCents, 7500);
                assert.equal(partial.currentStatus, LoanStatus.ACTIVE);
                assert.equal(partial.updatedAt.getTime(), at(5).getTime());
                assert.equal(partial.loanedAmount.amountInCents, 10000);

                stored.applyPayment(Money.fromCents(7500), { userId: DEMO_USER_ID, at: at(6) });
                await repos.loanRepository.save(stored);
                const found = await repos.loanRepository.findById(loan.id);
                assert.ok(found);
                assert.equal(found.currentStatus, LoanStatus.PAID);
                assert.equal(found.settledBy, DEMO_USER_ID);
                assert.equal(found.settledAt?.getTime(), at(6).getTime());
                assert.equal((await repos.loanRepository.findByGroup(DEMO_GROUP_ID)).length, 1);
            }));

        void test("R10: un objeto guardado no se altera por mutar la copia entregada despues", () =>
            withRepos(async (repos) => {
                const loan = newLoan();
                await repos.loanRepository.save(loan);
                const copy = await repos.loanRepository.findById(loan.id);
                copy?.settle({ userId: DEMO_USER_ID, at: at(1) });
                const again = await repos.loanRepository.findById(loan.id);
                assert.equal(again?.currentStatus, LoanStatus.ACTIVE);
            }));

        void test("R10: findByGroup devuelve solo los prestamos del hogar en orden de insercion", () =>
            withRepos(async (repos) => {
                const other = await otherGroup(repos);
                const first = newLoan({ minute: 3 });
                const second = newLoan({ minute: 1 });
                const foreign = newLoan({ groupId: other });
                for (const loan of [first, second, foreign]) await repos.loanRepository.save(loan);
                const found = await repos.loanRepository.findByGroup(DEMO_GROUP_ID);
                assert.deepEqual(
                    found.map((loan) => loan.id),
                    [first.id, second.id],
                );
            }));

        void test("R10: search filtra por hogar, estado, prestamista, prestatario y parte", () =>
            withRepos(async (repos) => {
                const other = await otherGroup(repos);
                const forward = newLoan({ minute: 1 });
                const backward = newLoan({ lenderId: OTHER_USER_ID, borrowerId: DEMO_USER_ID, minute: 2 });
                const foreign = newLoan({ groupId: other, minute: 3 });
                const paid = newLoan({ minute: 4 });
                paid.settle({ userId: DEMO_USER_ID, at: at(9) });
                for (const loan of [forward, backward, foreign, paid]) await repos.loanRepository.save(loan);
                const idsOf = async (query: Parameters<typeof repos.loanRepository.search>[0]) =>
                    (await repos.loanRepository.search(query)).items.map((loan) => loan.id).sort();
                const sorted = (...loans: Loan[]) => loans.map((loan) => loan.id).sort();

                assert.deepEqual(await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID }), sorted(forward, backward, paid));
                assert.deepEqual(await idsOf({ ...PAGE, groupId: other }), sorted(foreign));
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, status: LoanStatus.ACTIVE }),
                    sorted(forward, backward),
                );
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, status: LoanStatus.PAID }),
                    sorted(paid),
                );
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, lenderId: OTHER_USER_ID }),
                    sorted(backward),
                );
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, borrowerId: OTHER_USER_ID }),
                    sorted(forward, paid),
                );
                assert.deepEqual(
                    await idsOf({
                        ...PAGE,
                        groupId: DEMO_GROUP_ID,
                        partyUserId: OTHER_USER_ID,
                        status: LoanStatus.ACTIVE,
                    }),
                    sorted(forward, backward),
                );
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: other, partyUserId: DEMO_USER_ID.toUpperCase() }),
                    sorted(foreign),
                );
            }));

        void test("R10: search ordena con desempate estable y pagina con el total", () =>
            withRepos(async (repos) => {
                const loans = [
                    newLoan({ amountInCents: 300, minute: 1 }),
                    newLoan({ amountInCents: 100, minute: 2 }),
                    newLoan({ amountInCents: 300, minute: 2 }),
                    newLoan({ amountInCents: 200, minute: 3 }),
                ];
                for (const loan of loans) await repos.loanRepository.save(loan);
                const ids = async (query: Parameters<typeof repos.loanRepository.search>[0]) =>
                    (await repos.loanRepository.search(query)).items.map((loan) => loan.id);

                assert.deepEqual(await ids({ ...PAGE, groupId: DEMO_GROUP_ID }), [
                    loans[3].id,
                    loans[2].id,
                    loans[1].id,
                    loans[0].id,
                ]);
                assert.deepEqual(await ids({ ...PAGE, groupId: DEMO_GROUP_ID, sortBy: "createdAt", order: "asc" }), [
                    loans[0].id,
                    loans[1].id,
                    loans[2].id,
                    loans[3].id,
                ]);
                assert.deepEqual(
                    await ids({ ...PAGE, groupId: DEMO_GROUP_ID, sortBy: "amountInCents", order: "desc" }),
                    [loans[2].id, loans[0].id, loans[3].id, loans[1].id],
                );

                const second = await repos.loanRepository.search({
                    page: 2,
                    limit: 3,
                    groupId: DEMO_GROUP_ID,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((loan) => loan.id),
                    [loans[3].id],
                );
                const past = await repos.loanRepository.search({ page: 9, limit: 3, groupId: DEMO_GROUP_ID });
                assert.deepEqual([past.items.length, past.total], [0, 4]);
            }));
    });
}
