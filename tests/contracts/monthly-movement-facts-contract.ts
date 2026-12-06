import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType } from "../../src/domain/enums.js";
import { addAccount, INSIDE, REPORT_RANGE } from "../support/report-facts.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

async function save(
    repos: ContractRepositories,
    accountId: string,
    props: {
        type?: MovementType;
        amountInCents: number;
        date?: Date;
        category?: MovementCategory;
        to?: string;
        cashLoan?: boolean;
    },
): Promise<string> {
    const id = randomUUID();
    await repos.movementRepository.save(
        Movement.create({
            id,
            accountId,
            destinationAccountId: props.to ?? null,
            type: props.type ?? MovementType.EXPENSE,
            amountInCents: props.amountInCents,
            category: props.category ?? null,
            isCashLoan: props.cashLoan ?? false,
            description: "mov",
            date: props.date ?? INSIDE,
        }),
    );
    return id;
}

export function defineMonthlyMovementFactsContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`monthly movement facts contract: ${label}`, () => {
        async function withBackend(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R10: devuelve movimientos de cualquier tipo como datos planos y sin descripcion", () =>
            withBackend(async (repos) => {
                const mine = await addAccount(repos);
                const card = await addAccount(repos, { type: AccountType.CREDIT });
                const expense = await save(repos, mine.id, {
                    amountInCents: 300,
                    category: MovementCategory.GROCERIES,
                });
                const income = await save(repos, mine.id, { type: MovementType.INCOME, amountInCents: 9_000 });
                const transfer = await save(repos, mine.id, {
                    type: MovementType.TRANSFER,
                    amountInCents: 70,
                    to: card.id,
                });

                const facts = await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 100);
                assert.deepEqual(facts.map((fact) => fact.id).sort(), [expense, income, transfer].sort());
                const byId = new Map(facts.map((fact) => [fact.id, fact]));
                assert.deepEqual(byId.get(expense), {
                    id: expense,
                    accountId: mine.id,
                    destinationAccountId: null,
                    type: "EXPENSE",
                    category: "GROCERIES",
                    amountInCents: 300,
                    cashLoan: false,
                    reimbursementKind: null,
                });
                assert.deepEqual(byId.get(transfer), {
                    id: transfer,
                    accountId: mine.id,
                    destinationAccountId: card.id,
                    type: "TRANSFER",
                    category: null,
                    amountInCents: 70,
                    cashLoan: false,
                    reimbursementKind: null,
                });
            }));

        void test("R25: un prestamo de efectivo sale en los hechos con cashLoan true y sin categoria", () =>
            withBackend(async (repos) => {
                const mine = await addAccount(repos);
                const loan = await save(repos, mine.id, { amountInCents: 400, cashLoan: true });
                const own = await save(repos, mine.id, { amountInCents: 50 });
                const facts = await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 100);
                const byId = new Map(facts.map((fact) => [fact.id, fact]));
                assert.deepEqual(byId.get(loan), {
                    id: loan,
                    accountId: mine.id,
                    destinationAccountId: null,
                    type: "EXPENSE",
                    category: null,
                    amountInCents: 400,
                    cashLoan: true,
                    reimbursementKind: null,
                });
                assert.equal(byId.get(own)?.cashLoan, false);
            }));

        void test("R10: el intervalo es semiabierto [from, to)", () =>
            withBackend(async (repos) => {
                const mine = await addAccount(repos);
                const atFrom = await save(repos, mine.id, { amountInCents: 1, date: REPORT_RANGE.from });
                await save(repos, mine.id, { amountInCents: 2, date: REPORT_RANGE.to });
                await save(repos, mine.id, { amountInCents: 3, date: new Date(REPORT_RANGE.from.getTime() - 1) });
                const last = await save(repos, mine.id, {
                    amountInCents: 4,
                    date: new Date(REPORT_RANGE.to.getTime() - 1),
                });
                const facts = await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 100);
                assert.deepEqual(
                    facts.map((fact) => fact.id),
                    [atFrom, last],
                );
            }));

        void test("R10: incluye abonos por cuenta destino, una transferencia entre dos cuentas pedidas sale una vez y las ajenas no", () =>
            withBackend(async (repos) => {
                const debit = await addAccount(repos);
                const card = await addAccount(repos, { type: AccountType.CREDIT });
                const foreign = await addAccount(repos);
                const payment = await save(repos, foreign.id, {
                    type: MovementType.TRANSFER,
                    amountInCents: 500,
                    to: card.id,
                });
                const between = await save(repos, debit.id, {
                    type: MovementType.TRANSFER,
                    amountInCents: 200,
                    to: card.id,
                });
                await save(repos, foreign.id, { amountInCents: 999 });

                const onlyCard = await repos.reportDataRepository.monthlyMovementFacts([card.id], REPORT_RANGE, 100);
                assert.deepEqual(onlyCard.map((fact) => fact.id).sort(), [payment, between].sort());

                const both = await repos.reportDataRepository.monthlyMovementFacts(
                    [debit.id, card.id],
                    REPORT_RANGE,
                    100,
                );
                assert.deepEqual(both.map((fact) => fact.id).sort(), [payment, between].sort());
            }));

        void test("R10: ordena por fecha e inserta en orden estable, y limit corta sin repetir", () =>
            withBackend(async (repos) => {
                const mine = await addAccount(repos);
                const late = await save(repos, mine.id, { amountInCents: 1, date: new Date("2026-11-20T12:00:00Z") });
                const early = await save(repos, mine.id, { amountInCents: 2, date: new Date("2026-11-02T12:00:00Z") });
                const tieA = await save(repos, mine.id, { amountInCents: 3, date: INSIDE });
                const tieB = await save(repos, mine.id, { amountInCents: 4, date: INSIDE });

                const all = await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 100);
                assert.deepEqual(
                    all.map((fact) => fact.id),
                    [early, tieA, tieB, late],
                );
                const two = await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 2);
                assert.deepEqual(
                    two.map((fact) => fact.id),
                    [early, tieA],
                );
                assert.deepEqual(await repos.reportDataRepository.monthlyMovementFacts([mine.id], REPORT_RANGE, 0), []);
            }));

        void test("R10: sin cuentas o con un id mal formado devuelve vacio", () =>
            withBackend(async (repos) => {
                assert.deepEqual(await repos.reportDataRepository.monthlyMovementFacts([], REPORT_RANGE, 100), []);
                assert.deepEqual(
                    await repos.reportDataRepository.monthlyMovementFacts(["not-a-uuid"], REPORT_RANGE, 100),
                    [],
                );
            }));
    });
}
