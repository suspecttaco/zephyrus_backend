import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Investment } from "../../src/domain/entities/investment.js";
import { InvestmentContributionRecord } from "../../src/domain/entities/investment-contribution-record.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

export function defineInvestmentContributionRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`investment contribution repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        async function investmentWithContributions(
            repos: ContractRepositories,
            entries: readonly { userId: string; amount: number }[],
        ): Promise<{ investment: Investment; contributions: InvestmentContributionRecord[] }> {
            const investment = Investment.create({
                id: randomUUID(),
                groupId: DEMO_GROUP_ID,
                name: "Fondo",
                createdBy: DEMO_USER_ID,
                now: at(0),
            });
            await repos.investmentRepository.save(investment);
            const contributions: InvestmentContributionRecord[] = [];
            for (const [index, entry] of entries.entries()) {
                const contribution = InvestmentContributionRecord.create({
                    id: randomUUID(),
                    investmentId: investment.id,
                    groupId: investment.groupId,
                    userId: entry.userId,
                    amountInCents: entry.amount,
                    now: at(index),
                });
                await repos.investmentContributionRepository.save(contribution);
                contributions.push(contribution);
            }
            return { investment, contributions };
        }

        void test("R13: save y search conservan todos los campos del aporte", () =>
            withRepos(async (repos) => {
                const { investment, contributions } = await investmentWithContributions(repos, [
                    { userId: OTHER_USER_ID, amount: 4000 },
                ]);
                const page = await repos.investmentContributionRepository.search({
                    ...PAGE,
                    investmentId: investment.id,
                });
                assert.equal(page.total, 1);
                const [stored] = page.items;
                assert.equal(stored.id, contributions[0].id);
                assert.equal(stored.investmentId, investment.id);
                assert.equal(stored.groupId, investment.groupId);
                assert.equal(stored.userId, OTHER_USER_ID);
                assert.equal(stored.amount.amountInCents, 4000);
                assert.equal(stored.createdAt.getTime(), at(0).getTime());
            }));

        void test("R12: search ordena por fecha y monto, desempata y pagina", () =>
            withRepos(async (repos) => {
                const { investment, contributions } = await investmentWithContributions(
                    repos,
                    [300, 100, 300, 200].map((amount) => ({ userId: DEMO_USER_ID, amount })),
                );
                const ids = async (
                    query: Partial<Parameters<typeof repos.investmentContributionRepository.search>[0]>,
                ) =>
                    (
                        await repos.investmentContributionRepository.search({
                            ...PAGE,
                            investmentId: investment.id,
                            ...query,
                        })
                    ).items.map((contribution) => contribution.id);
                assert.deepEqual(await ids({}), [
                    contributions[3].id,
                    contributions[2].id,
                    contributions[1].id,
                    contributions[0].id,
                ]);
                assert.deepEqual(
                    await ids({ sortBy: "createdAt", order: "asc" }),
                    contributions.map((contribution) => contribution.id),
                );
                assert.deepEqual(await ids({ sortBy: "amountInCents", order: "desc" }), [
                    contributions[2].id,
                    contributions[0].id,
                    contributions[3].id,
                    contributions[1].id,
                ]);
                const second = await repos.investmentContributionRepository.search({
                    page: 2,
                    limit: 3,
                    investmentId: investment.id,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((contribution) => contribution.id),
                    [contributions[3].id],
                );
            }));

        void test("R12: el filtro userId devuelve solo lo aportado por ese miembro", () =>
            withRepos(async (repos) => {
                const { investment, contributions } = await investmentWithContributions(repos, [
                    { userId: DEMO_USER_ID, amount: 100 },
                    { userId: OTHER_USER_ID, amount: 200 },
                    { userId: DEMO_USER_ID, amount: 300 },
                ]);
                const mine = await repos.investmentContributionRepository.search({
                    ...PAGE,
                    investmentId: investment.id,
                    userId: DEMO_USER_ID.toUpperCase(),
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(mine.total, 2);
                assert.deepEqual(
                    mine.items.map((contribution) => contribution.id),
                    [contributions[0].id, contributions[2].id],
                );
            }));

        void test("R12: los aportes de una inversion no aparecen en otra", () =>
            withRepos(async (repos) => {
                const first = await investmentWithContributions(repos, [
                    { userId: DEMO_USER_ID, amount: 100 },
                    { userId: DEMO_USER_ID, amount: 200 },
                ]);
                const second = await investmentWithContributions(repos, [{ userId: DEMO_USER_ID, amount: 500 }]);
                const page = await repos.investmentContributionRepository.search({
                    ...PAGE,
                    investmentId: second.investment.id,
                });
                assert.deepEqual(
                    page.items.map((contribution) => contribution.id),
                    [second.contributions[0].id],
                );
                assert.equal(
                    (
                        await repos.investmentContributionRepository.search({
                            ...PAGE,
                            investmentId: first.investment.id,
                        })
                    ).total,
                    2,
                );
                const none = await repos.investmentContributionRepository.search({ ...PAGE, investmentId: NOT_A_UUID });
                assert.deepEqual(none, { items: [], total: 0 });
            }));
    });
}
