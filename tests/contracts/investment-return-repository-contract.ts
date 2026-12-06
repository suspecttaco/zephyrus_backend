import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Investment } from "../../src/domain/entities/investment.js";
import { InvestmentReturnRecord } from "../../src/domain/entities/investment-return-record.js";
import { DEMO_GROUP_ID, DEMO_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

export function defineInvestmentReturnRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`investment return repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function investmentWithReturns(
            repos: ContractRepositories,
            amounts: readonly number[],
        ): Promise<{ investment: Investment; returns: InvestmentReturnRecord[] }> {
            const investment = Investment.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                name: "Fondo",
                createdBy: DEMO_USER_ID,
                now: at(0),
            });
            await repos.investmentRepository.save(investment);
            const returns: InvestmentReturnRecord[] = [];
            for (const [index, amount] of amounts.entries()) {
                const record = InvestmentReturnRecord.create({
                    id: randomUUID(),
                    investmentId: investment.id,
                    groupId: investment.groupId,
                    amountInCents: amount,
                    description: index === 0 ? `ñ 日本 '); DROP TABLE rendimientos_inversion;--` : null,
                    registeredBy: DEMO_USER_ID,
                    now: at(index),
                });
                await repos.investmentReturnRepository.save(record);
                returns.push(record);
            }
            return { investment, returns };
        }

        void test("R13: save y search conservan todos los campos, con monto negativo y descripcion", () =>
            withRepos(async (repos) => {
                const { investment, returns } = await investmentWithReturns(repos, [-4000, 250]);
                const page = await repos.investmentReturnRepository.search({
                    ...PAGE,
                    investmentId: investment.id,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(page.total, 2);
                const [negative, positive] = page.items;
                assert.equal(negative.id, returns[0].id);
                assert.equal(negative.investmentId, investment.id);
                assert.equal(negative.groupId, investment.groupId);
                assert.equal(negative.amountInCents, -4000);
                assert.equal(negative.description, returns[0].description);
                assert.equal(negative.registeredBy, DEMO_USER_ID);
                assert.equal(negative.createdAt.getTime(), at(0).getTime());
                assert.equal(positive.amountInCents, 250);
                assert.equal(positive.description, null);
            }));

        void test("R12: search ordena por fecha y monto con signo, desempata y pagina", () =>
            withRepos(async (repos) => {
                const { investment, returns } = await investmentWithReturns(repos, [300, -100, 300, 200]);
                const ids = async (query: Partial<Parameters<typeof repos.investmentReturnRepository.search>[0]>) =>
                    (
                        await repos.investmentReturnRepository.search({
                            ...PAGE,
                            investmentId: investment.id,
                            ...query,
                        })
                    ).items.map((record) => record.id);
                assert.deepEqual(await ids({}), [returns[3].id, returns[2].id, returns[1].id, returns[0].id]);
                assert.deepEqual(await ids({ sortBy: "amountInCents", order: "asc" }), [
                    returns[1].id,
                    returns[3].id,
                    returns[0].id,
                    returns[2].id,
                ]);
                const second = await repos.investmentReturnRepository.search({
                    page: 2,
                    limit: 3,
                    investmentId: investment.id,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((record) => record.id),
                    [returns[3].id],
                );
            }));

        void test("R12: los rendimientos de una inversion no aparecen en otra", () =>
            withRepos(async (repos) => {
                await investmentWithReturns(repos, [100, 200]);
                const second = await investmentWithReturns(repos, [500]);
                const page = await repos.investmentReturnRepository.search({
                    ...PAGE,
                    investmentId: second.investment.id,
                });
                assert.deepEqual(
                    page.items.map((record) => record.id),
                    [second.returns[0].id],
                );
                const none = await repos.investmentReturnRepository.search({ ...PAGE, investmentId: NOT_A_UUID });
                assert.deepEqual(none, { items: [], total: 0 });
            }));
    });
}
