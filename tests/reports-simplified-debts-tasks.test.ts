import { test } from "node:test";
import assert from "node:assert/strict";
import { createComputeTasks } from "../src/application/compute/index.js";
import { netsFromCrossBalances } from "../src/application/net-balances.js";
import { GetGroupDebts } from "../src/application/use-cases/groups/get-group-debts.js";
import { pairOf } from "../src/domain/cross-balance-deltas.js";
import { UserRole } from "../src/domain/enums.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, seedFixtures } from "./contracts/fixtures.js";

const debts = createComputeTasks({ threadId: 0 })["reports.simplified-debts"];

const ids = ["a", "b", "c", "d", "e"].map((letter) => `00000000-0000-4000-8000-00000000000${letter}`);
const [A, B, C, D, E] = ids;

function checkInvariants(nets: { userId: string; netInCents: number }[]) {
    const result = debts({ nets });
    assert.equal(
        result.nodes.reduce((total, node) => total + node.netInCents, 0),
        0,
    );
    for (const node of result.nodes) {
        const incoming = result.edges
            .filter((edge) => edge.creditorId === node.userId)
            .reduce((total, edge) => total + edge.amountInCents, 0);
        const outgoing = result.edges
            .filter((edge) => edge.debtorId === node.userId)
            .reduce((total, edge) => total + edge.amountInCents, 0);
        assert.equal(incoming - outgoing, node.netInCents);
    }
    const withBalance = result.nodes.filter((node) => node.netInCents !== 0).length;
    assert.ok(result.transferCount <= Math.max(0, withBalance - 1));
    assert.equal(
        result.totalTransferInCents,
        result.edges.reduce((total, edge) => total + edge.amountInCents, 0),
    );
    assert.equal(result.transferCount, result.edges.length);
    assert.equal(result.settled, result.edges.length === 0);
    return result;
}

void test("R7: nodos por neto descendente y userId, aristas por monto descendente, deudor y acreedor", () => {
    const result = checkInvariants([
        { userId: C, netInCents: -500 },
        { userId: B, netInCents: 0 },
        { userId: A, netInCents: 700 },
        { userId: D, netInCents: -200 },
    ]);
    assert.deepEqual(result.nodes, [
        { userId: A, netInCents: 700 },
        { userId: B, netInCents: 0 },
        { userId: D, netInCents: -200 },
        { userId: C, netInCents: -500 },
    ]);
    assert.deepEqual(result.edges, [
        { debtorId: C, creditorId: A, amountInCents: 500 },
        { debtorId: D, creditorId: A, amountInCents: 200 },
    ]);
    assert.equal(result.totalTransferInCents, 700);
    assert.equal(result.transferCount, 2);
    assert.equal(result.settled, false);
});

void test("R7: hogar saldado, un solo miembro y sin miembros", () => {
    assert.deepEqual(
        debts({
            nets: [
                { userId: A, netInCents: 0 },
                { userId: B, netInCents: 0 },
            ],
        }),
        {
            nodes: [
                { userId: A, netInCents: 0 },
                { userId: B, netInCents: 0 },
            ],
            edges: [],
            totalTransferInCents: 0,
            transferCount: 0,
            settled: true,
        },
    );
    assert.equal(checkInvariants([{ userId: A, netInCents: 0 }]).settled, true);
    assert.deepEqual(debts({ nets: [] }), {
        nodes: [],
        edges: [],
        totalTransferInCents: 0,
        transferCount: 0,
        settled: true,
    });
});

void test("R7: los empates son deterministas e independientes del orden de entrada", () => {
    const nets = [
        { userId: A, netInCents: 300 },
        { userId: B, netInCents: 300 },
        { userId: C, netInCents: -300 },
        { userId: D, netInCents: -300 },
    ];
    const first = checkInvariants(nets);
    assert.deepEqual(first.edges, [
        { debtorId: C, creditorId: A, amountInCents: 300 },
        { debtorId: D, creditorId: B, amountInCents: 300 },
    ]);
    assert.deepEqual(debts({ nets: [...nets].reverse() }), first);
    assert.deepEqual(debts({ nets: [nets[2], nets[0], nets[3], nets[1]] }), first);
});

void test("R7: la invariante se cumple con muchos saldos que suman cero", () => {
    const nets = [
        { userId: A, netInCents: 1234 },
        { userId: B, netInCents: -234 },
        { userId: C, netInCents: 77 },
        { userId: D, netInCents: -1000 },
        { userId: E, netInCents: -77 },
    ];
    const result = checkInvariants(nets);
    assert.equal(result.settled, false);
});

void test("R7: las aristas son idénticas a las de GetGroupDebts para los mismos saldos cruzados", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const apply = (debtor: string, creditor: string, cents: number) =>
        repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [pairOf(debtor, creditor, Money.fromCents(cents))]);
    await apply(B, DEMO_USER_ID, 1000);
    await apply(C, DEMO_USER_ID, 1000);
    await apply(D, A, 400);
    await apply(DEMO_USER_ID, E, 300);
    await apply(A, B, 150);
    const rows = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    const members = await repos.groupMembershipRepository.findByGroup(DEMO_GROUP_ID);
    const nets = netsFromCrossBalances(
        rows,
        members.map((member) => member.userId),
    );
    const viaTask = debts({ nets: nets.map(({ userId, net }) => ({ userId, netInCents: net })) });
    const viaUseCase = await new GetGroupDebts(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.crossBalanceRepository,
    ).execute({ context: { ownerUserId: DEMO_USER_ID, role: UserRole.MEMBER }, groupId: DEMO_GROUP_ID });
    assert.ok(viaUseCase.length >= 3);
    assert.deepEqual(viaTask.edges, viaUseCase);
    checkInvariants(viaTask.nodes);
});
