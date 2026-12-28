import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { netsFromCrossBalances } from "../src/application/net-balances.js";
import type { AuthenticatedContext } from "../src/application/request-context.js";
import { GetGroupDebts } from "../src/application/use-cases/groups/get-group-debts.js";
import { GetGroupNetBalances } from "../src/application/use-cases/groups/get-group-net-balances.js";
import { simplifyDebts } from "../src/application/use-cases/simplify-debts.js";
import { pairOf } from "../src/domain/cross-balance-deltas.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import { Money } from "../src/domain/value-objects/money.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "./contracts/fixtures.js";

const ctx = (ownerUserId: string, role: UserRole = UserRole.MEMBER): AuthenticatedContext => ({ ownerUserId, role });

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    const owe = (debtorId: string, creditorId: string, cents: number, groupId = DEMO_GROUP_ID) =>
        repos.crossBalanceRepository.applyDeltas(groupId, [pairOf(debtorId, creditorId, Money.fromCents(cents))]);
    const balances = new GetGroupNetBalances(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.crossBalanceRepository,
    );
    const debts = new GetGroupDebts(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.crossBalanceRepository,
    );
    return { repos, owe, balances, debts };
}

const sumNets = (nets: { net: number }[]) => nets.reduce((acc, item) => acc + item.net, 0);

void test("R7: un hogar sin saldos lista a cada miembro en 0 con orden por userId", async () => {
    const { balances } = await setup();
    const nets = await balances.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
    assert.deepEqual(nets, [
        { userId: DEMO_USER_ID, net: 0 },
        { userId: OTHER_USER_ID, net: 0 },
    ]);
});

void test("R7: los netos suman 0 y salen por neto descendente", async () => {
    const { owe, balances } = await setup();
    await owe(OTHER_USER_ID, DEMO_USER_ID, 700);
    const nets = await balances.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
    assert.deepEqual(nets, [
        { userId: DEMO_USER_ID, net: 700 },
        { userId: OTHER_USER_ID, net: -700 },
    ]);
    assert.equal(sumNets(nets), 0);
});

void test("R7: un usuario con filas que ya no es miembro sigue apareciendo y la suma sigue en 0", async () => {
    const { repos, owe, balances } = await setup();
    const gone = randomUUID();
    await owe(gone, DEMO_USER_ID, 250);
    const nets = await balances.execute({ context: ctx(OTHER_USER_ID), groupId: DEMO_GROUP_ID });
    assert.deepEqual(nets.map((item) => item.userId).sort(), [DEMO_USER_ID, OTHER_USER_ID, gone].sort());
    assert.equal(nets.find((item) => item.userId === gone)?.net, -250);
    assert.equal(sumNets(nets), 0);
    assert.equal((await repos.groupMembershipRepository.findByGroup(DEMO_GROUP_ID)).length, 2);
});

void test("R7: netsFromCrossBalances ignora filas en 0, empata por userId y pasa los ids a minusculas", async () => {
    const { repos, owe } = await setup();
    await owe(OTHER_USER_ID, DEMO_USER_ID, 100);
    await owe(DEMO_USER_ID, OTHER_USER_ID, 100);
    const rows = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.equal(rows.length, 1);
    assert.deepEqual(netsFromCrossBalances(rows, [OTHER_USER_ID.toUpperCase(), DEMO_USER_ID]), [
        { userId: DEMO_USER_ID, net: 0 },
        { userId: OTHER_USER_ID, net: 0 },
    ]);
});

void test("R7: los saldos de otro hogar no entran", async () => {
    const { owe, balances } = await setup();
    await owe(OTHER_USER_ID, DEMO_USER_ID, 500, randomUUID());
    const nets = await balances.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
    assert.ok(nets.every((item) => item.net === 0));
});

void test("R9: deudas de un hogar vacio o saldado es una lista vacia", async () => {
    const { owe, debts } = await setup();
    assert.deepEqual(await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID }), []);
    await owe(OTHER_USER_ID, DEMO_USER_ID, 100);
    await owe(DEMO_USER_ID, OTHER_USER_ID, 100);
    assert.deepEqual(await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID }), []);
});

void test("R9: cadena A debe a B y B debe a C se resume en pagos directos", async () => {
    const { repos, owe, debts } = await setup();
    const third = randomUUID();
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: third, role: GroupRole.MEMBER }),
    );
    await owe(DEMO_USER_ID, OTHER_USER_ID, 100);
    await owe(OTHER_USER_ID, third, 100);
    assert.deepEqual(await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID }), [
        { debtorId: DEMO_USER_ID, creditorId: third, amountInCents: 100 },
    ]);
});

function mulberry32(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

void test("R9: propiedades con semilla fija del plan de deudas (500 hogares aleatorios)", async () => {
    const random = mulberry32(424242);
    for (let run = 0; run < 500; run++) {
        const { repos, owe, debts, balances } = await setup();
        const people = Array.from({ length: 2 + Math.floor(random() * 7) }, () => randomUUID());
        for (const userId of people) {
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: DEMO_GROUP_ID, userId, role: GroupRole.MEMBER }),
            );
        }
        const edges = Math.floor(random() * 15);
        for (let edge = 0; edge < edges; edge++) {
            const debtor = people[Math.floor(random() * people.length)];
            const creditor = people[Math.floor(random() * people.length)];
            if (debtor === creditor) continue;
            await owe(debtor, creditor, 1 + Math.floor(random() * 100_000));
        }

        const nets = await balances.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
        const plan = await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
        assert.equal(sumNets(nets), 0);

        const open = nets.filter((item) => item.net !== 0).length;
        assert.ok(plan.length <= Math.max(open - 1, 0), `a lo sumo n - 1 pagos (caso ${String(run)})`);
        assert.ok(plan.every((payment) => payment.amountInCents > 0));
        const debtors = new Set(plan.map((payment) => payment.debtorId));
        assert.ok(
            plan.every((payment) => !debtors.has(payment.creditorId)),
            `nadie es deudor y acreedor (caso ${String(run)})`,
        );

        const after = new Map(nets.map((item) => [item.userId, item.net]));
        for (const payment of plan) {
            after.set(payment.debtorId, (after.get(payment.debtorId) ?? 0) + payment.amountInCents);
            after.set(payment.creditorId, (after.get(payment.creditorId) ?? 0) - payment.amountInCents);
        }
        assert.ok(
            [...after.values()].every((value) => value === 0),
            `aplicar deja todo en 0 (caso ${String(run)})`,
        );

        const sorted = [...plan].sort(
            (a, b) =>
                b.amountInCents - a.amountInCents ||
                (a.debtorId < b.debtorId ? -1 : a.debtorId > b.debtorId ? 1 : 0) ||
                (a.creditorId < b.creditorId ? -1 : a.creditorId > b.creditorId ? 1 : 0),
        );
        assert.deepEqual(plan, sorted, `orden de salida estable (caso ${String(run)})`);
        assert.deepEqual(await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID }), plan);
    }
});

void test("R9: la estabilidad depende de los ids y no del orden de lectura de los miembros", async () => {
    const { repos, owe, debts } = await setup();
    const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const userId of [a, b, c, d]) {
        await repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: DEMO_GROUP_ID, userId, role: GroupRole.MEMBER }),
        );
    }
    await owe(a, c, 100);
    await owe(b, d, 100);
    const first = await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID });
    const nets = [a, b, c, d].map((userId) => ({
        userId,
        net: userId === a || userId === b ? -100 : 100,
    }));
    assert.equal(simplifyDebts(nets).length, 2);
    assert.equal(first.length, 2);
    assert.deepEqual(await debts.execute({ context: ctx(DEMO_USER_ID), groupId: DEMO_GROUP_ID }), first);
});

void test("R10: el lector del hogar lee; un no miembro recibe Forbidden; el administrador del sistema ajeno también", async () => {
    const { repos, balances, debts } = await setup();
    const reader = randomUUID();
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: DEMO_GROUP_ID, userId: reader, role: GroupRole.READER }),
    );
    for (const useCase of [balances, debts]) {
        await useCase.execute({ context: ctx(reader, UserRole.READER), groupId: DEMO_GROUP_ID });
        await assert.rejects(
            useCase.execute({ context: ctx(randomUUID(), UserRole.SYSTEM_ADMIN), groupId: DEMO_GROUP_ID }),
            ForbiddenError,
        );
        await assert.rejects(useCase.execute({ context: ctx(randomUUID()), groupId: DEMO_GROUP_ID }), ForbiddenError);
        await assert.rejects(useCase.execute({ context: ctx(randomUUID()), groupId: randomUUID() }), ForbiddenError);
        await assert.rejects(
            useCase.execute({ context: ctx(randomUUID(), UserRole.SYSTEM_ADMIN), groupId: randomUUID() }),
            ForbiddenError,
        );
        await assert.rejects(useCase.execute({ context: ctx(DEMO_USER_ID), groupId: "no-es-uuid" }), ForbiddenError);
    }
});
