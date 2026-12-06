import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Group } from "../../src/domain/entities/group.js";
import { Investment } from "../../src/domain/entities/investment.js";
import { InvestmentStatus } from "../../src/domain/enums.js";
import { DEMO_GROUP_ID, DEMO_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const NOT_A_UUID = "not-a-uuid";
const PAGE = { page: 1, limit: 50 } as const;
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 10, minute));

function newInvestment(
    overrides: Partial<{
        id: string;
        groupId: string;
        name: string;
        expectedReturn: number | null;
        minute: number;
    }> = {},
): Investment {
    return Investment.create({
        id: overrides.id ?? randomUUID(),
        groupId: overrides.groupId ?? DEMO_GROUP_ID,
        name: overrides.name ?? "Fondo",
        expectedReturn: overrides.expectedReturn,
        createdBy: DEMO_USER_ID,
        now: at(overrides.minute ?? 0),
    });
}

export function defineInvestmentRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`investment repository contract: ${label}`, () => {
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

        void test("R13: save y findById conservan todos los campos, incluido expectedReturn decimal", () =>
            withRepos(async (repos) => {
                const investment = newInvestment({
                    name: `O'Brien "x" ñ 日本 '); DROP TABLE inversiones;--`,
                    expectedReturn: 12.34,
                });
                await repos.investmentRepository.save(investment);
                const found = await repos.investmentRepository.findById(investment.id);
                assert.deepEqual(found?.toProps(), investment.toProps());
                assert.equal(
                    (await repos.investmentRepository.findById(investment.id.toUpperCase()))?.id,
                    investment.id,
                );
            }));

        void test("R13: expectedReturn 0, 1000 y nulo hacen ida y vuelta", () =>
            withRepos(async (repos) => {
                for (const expectedReturn of [0, 1000, 0.07, null]) {
                    const investment = newInvestment({ expectedReturn });
                    await repos.investmentRepository.save(investment);
                    const found = await repos.investmentRepository.findById(investment.id);
                    assert.equal(found?.expectedReturn, expectedReturn);
                }
            }));

        void test("R13: un id inexistente o mal formado devuelve null", () =>
            withRepos(async (repos) => {
                assert.equal(await repos.investmentRepository.findById(randomUUID()), null);
                assert.equal(await repos.investmentRepository.findById(NOT_A_UUID), null);
                assert.deepEqual(await repos.investmentRepository.findByGroup(NOT_A_UUID), []);
                const page = await repos.investmentRepository.search({ ...PAGE, groupId: NOT_A_UUID });
                assert.deepEqual(page, { items: [], total: 0 });
            }));

        void test("R13: save repetido actualiza solo totales, estado y fecha de cambio", () =>
            withRepos(async (repos) => {
                const investment = newInvestment();
                await repos.investmentRepository.save(investment);
                const stored = await repos.investmentRepository.findById(investment.id);
                assert.ok(stored);
                stored.registerContribution(DEMO_USER_ID, 2500, at(5));
                stored.registerReturn(-300, at(6));
                await repos.investmentRepository.save(stored);
                const found = await repos.investmentRepository.findById(investment.id);
                assert.ok(found);
                assert.equal(found.investedAmount.amountInCents, 2500);
                assert.equal(found.totalReturn, -300);
                assert.equal(found.updatedAt.getTime(), at(6).getTime());
                assert.equal(found.name, investment.name);
                assert.equal(found.createdAt.getTime(), at(0).getTime());

                stored.liquidate();
                await repos.investmentRepository.save(stored);
                assert.equal((await repos.investmentRepository.findById(investment.id))?.currentStatus, "LIQUIDATED");
                assert.equal((await repos.investmentRepository.findByGroup(DEMO_GROUP_ID)).length, 1);
            }));

        void test("R13: un objeto guardado no se altera por mutar la copia entregada despues", () =>
            withRepos(async (repos) => {
                const investment = newInvestment();
                await repos.investmentRepository.save(investment);
                const copy = await repos.investmentRepository.findById(investment.id);
                copy?.registerContribution(DEMO_USER_ID, 100);
                const again = await repos.investmentRepository.findById(investment.id);
                assert.equal(again?.investedAmount.amountInCents, 0);
            }));

        void test("R12: findByGroup y search aislan por hogar y filtran por estado", () =>
            withRepos(async (repos) => {
                const other = await otherGroup(repos);
                const first = newInvestment({ minute: 1 });
                const second = newInvestment({ minute: 2 });
                const foreign = newInvestment({ groupId: other, minute: 3 });
                second.liquidate();
                for (const investment of [first, second, foreign]) await repos.investmentRepository.save(investment);
                const found = await repos.investmentRepository.findByGroup(DEMO_GROUP_ID);
                assert.deepEqual(
                    found.map((investment) => investment.id),
                    [first.id, second.id],
                );
                const idsOf = async (query: Parameters<typeof repos.investmentRepository.search>[0]) =>
                    (await repos.investmentRepository.search(query)).items.map((investment) => investment.id).sort();
                const sorted = (...items: Investment[]) => items.map((investment) => investment.id).sort();
                assert.deepEqual(await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID }), sorted(first, second));
                assert.deepEqual(await idsOf({ ...PAGE, groupId: other }), sorted(foreign));
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, status: InvestmentStatus.ACTIVE }),
                    sorted(first),
                );
                assert.deepEqual(
                    await idsOf({ ...PAGE, groupId: DEMO_GROUP_ID, status: InvestmentStatus.LIQUIDATED }),
                    sorted(second),
                );
            }));

        void test("R12: search ordena con desempate estable y pagina con el total", () =>
            withRepos(async (repos) => {
                const names = ["b", "a", "c", "a"];
                const investments = names.map((name, index) => newInvestment({ name, minute: [1, 2, 2, 3][index] }));
                investments[0].registerContribution(DEMO_USER_ID, 300);
                investments[1].registerContribution(DEMO_USER_ID, 100);
                investments[2].registerContribution(DEMO_USER_ID, 300);
                for (const investment of investments) await repos.investmentRepository.save(investment);
                const ids = async (query: Parameters<typeof repos.investmentRepository.search>[0]) =>
                    (await repos.investmentRepository.search(query)).items.map((investment) => investment.id);

                assert.deepEqual(await ids({ ...PAGE, groupId: DEMO_GROUP_ID }), [
                    investments[3].id,
                    investments[2].id,
                    investments[1].id,
                    investments[0].id,
                ]);
                assert.deepEqual(await ids({ ...PAGE, groupId: DEMO_GROUP_ID, sortBy: "createdAt", order: "asc" }), [
                    investments[0].id,
                    investments[1].id,
                    investments[2].id,
                    investments[3].id,
                ]);
                assert.deepEqual(
                    await ids({ ...PAGE, groupId: DEMO_GROUP_ID, sortBy: "investedInCents", order: "desc" }),
                    [investments[2].id, investments[0].id, investments[1].id, investments[3].id],
                );

                const second = await repos.investmentRepository.search({
                    page: 2,
                    limit: 3,
                    groupId: DEMO_GROUP_ID,
                    sortBy: "createdAt",
                    order: "asc",
                });
                assert.equal(second.total, 4);
                assert.deepEqual(
                    second.items.map((investment) => investment.id),
                    [investments[3].id],
                );
            }));
    });
}
