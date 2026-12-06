import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RegisterMovement } from "../../src/application/use-cases/register-movement.js";
import { MovementType } from "../../src/domain/enums.js";
import { BusinessConflictError, NegativeBalanceError } from "../../src/domain/errors.js";
import { ADMIN_ID, GROUP_ID, MEMBER2_ID, MEMBER_ID, ctx } from "../support/investment-world.js";
import type { InvestmentWorld } from "../support/investment-world.js";

export interface InvestmentConcurrencyBackend {
    world: InvestmentWorld;
    dispose(): Promise<void>;
}

const fulfilled = <T>(results: PromiseSettledResult<T>[]): T[] =>
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));

const rejected = (results: PromiseSettledResult<unknown>[]): unknown[] =>
    results.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason as unknown] : []));

// Un conflicto de negocio (409) y nunca un error de persistencia: la serializacion debe venir de los bloqueos.
const isConflict = (error: unknown): boolean =>
    error instanceof BusinessConflictError || error instanceof NegativeBalanceError;

// Los escenarios solo afirman invariantes que no dependen del orden de llegada.
export function defineInvestmentConcurrencyScenarios(
    label: string,
    start: () => Promise<InvestmentConcurrencyBackend>,
): void {
    void describe(`investment concurrency: ${label}`, () => {
        async function withWorld(body: (world: InvestmentWorld) => Promise<void>): Promise<void> {
            const backend = await start();
            try {
                await body(backend.world);
            } finally {
                await backend.dispose();
            }
        }

        const contribute = (
            world: InvestmentWorld,
            userId: string,
            investmentId: string,
            accountId: string,
            amount: number,
        ) => world.contribute.execute({ context: ctx(userId), investmentId, accountId, amountInCents: amount });

        async function totals(world: InvestmentWorld, investmentId: string) {
            const stored = await world.repos.investmentRepository.findById(investmentId);
            const page = await world.repos.investmentContributionRepository.search({
                page: 1,
                limit: 100,
                investmentId,
            });
            return {
                invested: stored?.investedAmount.amountInCents,
                rows: page.total,
                sum: page.items.reduce((total, item) => total + item.amount.amountInCents, 0),
            };
        }

        void test("R8: diez aportes simultaneos suman exactamente y descuentan la cuenta una vez cada uno", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const account = await world.accountFor(MEMBER_ID, 10000);
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, () => contribute(world, MEMBER_ID, investment.id, account.id, 250)),
                );
                assert.equal(fulfilled(results).length, 10);
                assert.deepEqual(await totals(world, investment.id), { invested: 2500, rows: 10, sum: 2500 });
                assert.equal(await world.balanceOf(account), 7500);
                assert.equal((await world.repos.movementRepository.findByAccount(account.id)).length, 10);
            }));

        void test("R8: dos aportes sobre una cuenta con saldo para uno dan un exito y un conflicto y el saldo no es negativo", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const account = await world.accountFor(MEMBER_ID, 100);
                const results = await Promise.allSettled([
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                ]);
                assert.equal(fulfilled(results).length, 1);
                const failures = rejected(results);
                assert.equal(failures.length, 1);
                assert.ok(failures.every(isConflict));
                assert.equal(await world.balanceOf(account), 0);
                assert.deepEqual(await totals(world, investment.id), { invested: 100, rows: 1, sum: 100 });
            }));

        void test("R8: aportes de varios miembros a la vez suman la suma exacta de los aceptados", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const first = await world.accountFor(MEMBER_ID, 250);
                const second = await world.accountFor(MEMBER2_ID, 250);
                const results = await Promise.allSettled([
                    ...Array.from({ length: 4 }, () => contribute(world, MEMBER_ID, investment.id, first.id, 100)),
                    ...Array.from({ length: 4 }, () => contribute(world, MEMBER2_ID, investment.id, second.id, 100)),
                ]);
                assert.equal(fulfilled(results).length, 4);
                assert.ok(rejected(results).every(isConflict));
                assert.deepEqual(await totals(world, investment.id), { invested: 400, rows: 4, sum: 400 });
                assert.equal((await world.balanceOf(first)) + (await world.balanceOf(second)), 100);
            }));

        void test("R11: diez rendimientos simultaneos suman exactamente con signo", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const results = await Promise.allSettled(
                    Array.from({ length: 10 }, (_, index) =>
                        world.registerReturn.execute({
                            context: ctx(ADMIN_ID),
                            investmentId: investment.id,
                            amountInCents: index % 2 === 0 ? 300 : -100,
                        }),
                    ),
                );
                assert.equal(fulfilled(results).length, 10);
                const stored = await world.repos.investmentRepository.findById(investment.id);
                assert.equal(stored?.totalReturn, 5 * 300 - 5 * 100);
                const page = await world.repos.investmentReturnRepository.search({
                    page: 1,
                    limit: 100,
                    investmentId: investment.id,
                });
                assert.equal(page.total, 10);
                assert.equal(
                    page.items.reduce((total, item) => total + item.amountInCents, 0),
                    1000,
                );
            }));

        void test("R4, R8: aportes, rendimientos y altas del mismo hogar a la vez no pierden ninguna escritura", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const account = await world.accountFor(MEMBER_ID, 10000);
                const results = await Promise.allSettled([
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                    world.create(ctx(ADMIN_ID), { name: "Otra" }),
                    world.registerReturn.execute({
                        context: ctx(ADMIN_ID),
                        investmentId: investment.id,
                        amountInCents: 40,
                    }),
                    contribute(world, MEMBER_ID, investment.id, account.id, 200),
                    world.create(ctx(ADMIN_ID), { name: "Tercera" }),
                ]);
                assert.equal(fulfilled<unknown>(results).length, 5);
                assert.equal((await world.repos.investmentRepository.findByGroup(GROUP_ID)).length, 3);
                const stored = await world.repos.investmentRepository.findById(investment.id);
                assert.equal(stored?.investedAmount.amountInCents, 300);
                assert.equal(stored.totalReturn, 40);
            }));

        void test("R8: un aporte y movimientos de la misma cuenta a la vez no se interbloquean y el saldo es exacto", () =>
            withWorld(async (world) => {
                const investment = await world.create(ctx(ADMIN_ID));
                const account = await world.accountFor(MEMBER_ID, 1000);
                const movement = new RegisterMovement(
                    world.repos.movementRepository,
                    world.repos.accountRepository,
                    world.repos.unitOfWork,
                );
                const income = () =>
                    movement.execute({
                        accountId: account.id,
                        type: MovementType.INCOME,
                        amountInCents: 50,
                        description: "ingreso",
                        context: ctx(MEMBER_ID),
                    });
                const results = await Promise.allSettled([
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                    income(),
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                    income(),
                    contribute(world, MEMBER_ID, investment.id, account.id, 100),
                ]);
                assert.equal(fulfilled<unknown>(results).length, 5);
                assert.equal(await world.balanceOf(account), 1000 + 100 - 300);
                assert.deepEqual(await totals(world, investment.id), { invested: 300, rows: 3, sum: 300 });
            }));
    });
}
