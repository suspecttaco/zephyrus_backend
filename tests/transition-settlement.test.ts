import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { CrossBalanceLedger } from "../src/application/cross-balance-ledger.js";
import { CreateSettlement } from "../src/application/use-cases/settlements/create-settlement.js";
import { SettleDebt } from "../src/application/use-cases/settlements/settle-debt.js";
import { SettlementStatus } from "../src/domain/enums.js";
import {
    ForbiddenError,
    InvalidSettlementTransitionError,
    NoBalanceToSettleError,
    NotFoundError,
    SettlementExceedsDebtError,
} from "../src/domain/errors.js";
import { actorsFor } from "../src/domain/settlement-state-machine.js";
import type { ISettlementRepository } from "../src/domain/repositories/settlement-repository.js";
import { settlementHousehold } from "./support/settlement-household.js";
import type { Person, SettlementHousehold } from "./support/settlement-household.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;
const ALL = Object.values(SettlementStatus);

function mayAct(who: keyof SettlementHousehold["people"], from: SettlementStatus, to: SettlementStatus): boolean {
    const actors = actorsFor(from, to);
    if (who === "admin") return true;
    if (who === "debtor") return actors?.includes("debtor") ?? true;
    if (who === "creditor") return actors?.includes("creditor") ?? true;
    return false;
}

void test("R4/R6: matriz actor x par (de, a): 403 antes de 409 y el exito solo para el actor de la celda", async () => {
    const house = await settlementHousehold();
    const who = Object.keys(house.people) as (keyof SettlementHousehold["people"])[];
    for (const from of ALL) {
        for (const to of ALL) {
            for (const name of who) {
                const settlement = await house.seed(from);
                await house.owe(1000);
                const person: Person = house.people[name];
                const label = `${name}: ${from} -> ${to}`;
                const run = house.transition.execute({
                    context: person.context,
                    settlementId: settlement.id,
                    target: to,
                });
                const valid = actorsFor(from, to) !== null;
                if (
                    name === "third" ||
                    name === "reader" ||
                    name === "outsider" ||
                    name === "globalReader" ||
                    name === "globalAdmin"
                ) {
                    await assert.rejects(run, ForbiddenError, label);
                } else if (!mayAct(name, from, to)) {
                    await assert.rejects(run, ForbiddenError, label);
                } else if (!valid) {
                    await assert.rejects(run, InvalidSettlementTransitionError, label);
                } else {
                    assert.equal((await run).status, to, label);
                }
            }
        }
    }
});

void test("R4: el acreedor no marca PAID_UNDER_REVIEW ni el deudor VERIFIED_SETTLED o CANCELLED", async () => {
    const house = await settlementHousehold();
    const { debtor, creditor } = house.people;
    await house.owe(1000);
    const notified = await house.seed(NOTIFIED);
    await assert.rejects(
        house.transition.execute({ context: creditor.context, settlementId: notified.id, target: PAID_UNDER_REVIEW }),
        ForbiddenError,
    );
    const paid = await house.seed(PAID_UNDER_REVIEW);
    for (const target of [VERIFIED_SETTLED, CANCELLED]) {
        await assert.rejects(
            house.transition.execute({ context: debtor.context, settlementId: paid.id, target }),
            ForbiddenError,
            target,
        );
    }
    assert.deepEqual(await house.history(paid.id), []);
});

void test("R4: el administrador del hogar puede cualquier transicion valida y el del sistema ajeno ninguna", async () => {
    const house = await settlementHousehold();
    await house.owe(1000);
    const first = await house.seed(PAID_UNDER_REVIEW);
    assert.equal(
        (
            await house.transition.execute({
                context: house.people.admin.context,
                settlementId: first.id,
                target: VERIFIED_SETTLED,
            })
        ).status,
        VERIFIED_SETTLED,
    );
    const second = await house.seed(NOTIFIED);
    await assert.rejects(
        house.transition.execute({
            context: house.people.globalAdmin.context,
            settlementId: second.id,
            target: PAID_UNDER_REVIEW,
        }),
        ForbiddenError,
    );
});

void test("R5: una liquidacion eliminada da 404 a un miembro; un id inexistente da 403, tambien al administrador del sistema", async () => {
    const house = await settlementHousehold();
    const settlement = await house.seed();
    await house.repos.settlementRepository.softDelete(settlement.id, new Date());
    await assert.rejects(
        house.transition.execute({
            context: house.people.creditor.context,
            settlementId: settlement.id,
            target: NOTIFIED,
        }),
        NotFoundError,
    );
    const missing = randomUUID();
    await assert.rejects(
        house.transition.execute({ context: house.people.creditor.context, settlementId: missing, target: NOTIFIED }),
        ForbiddenError,
    );
    await assert.rejects(
        house.transition.execute({ context: house.people.globalAdmin.context, settlementId: "1", target: NOTIFIED }),
        ForbiddenError,
    );
});

void test("R5/R9: si la liquidacion desaparece entre la lectura previa y el bloqueo responde 404 sin escribir", async () => {
    const house = await settlementHousehold();
    const settlement = await house.seed();
    let reads = 0;
    const vanishing: ISettlementRepository = {
        findById: (id, options) => {
            reads += 1;
            return reads === 1 ? house.repos.settlementRepository.findById(id, options) : Promise.resolve(null);
        },
        search: (query) => house.repos.settlementRepository.search(query),
        findVerifiedByGroup: (groupId) => house.repos.settlementRepository.findVerifiedByGroup(groupId),
        save: (entry) => house.repos.settlementRepository.save(entry),
        softDelete: (id, at) => house.repos.settlementRepository.softDelete(id, at),
    };
    await assert.rejects(
        house.transitioner({ settlements: vanishing }).execute({
            context: house.people.creditor.context,
            settlementId: settlement.id,
            target: NOTIFIED,
        }),
        NotFoundError,
    );
    assert.deepEqual(await house.history(settlement.id), []);
});

void test("R12: cada transicion valida deja una entrada con el autor y ninguna si se rechaza", async () => {
    const house = await settlementHousehold();
    const { creditor, debtor, admin, third } = house.people;
    await house.owe(1000);
    const settlement = await house.seed();
    const run = (who: Person, target: SettlementStatus, notes?: string | null) =>
        house.transition.execute({ context: who.context, settlementId: settlement.id, target, notes });
    await run(creditor, NOTIFIED, "aviso");
    await run(debtor, PAID_UNDER_REVIEW);
    await run(admin, CALCULATED_PENDING, "no llego el pago");
    await run(creditor, NOTIFIED);
    await run(debtor, PAID_UNDER_REVIEW);
    await run(creditor, VERIFIED_SETTLED);
    const before = await house.history(settlement.id);
    assert.deepEqual(before, [
        { from: CALCULATED_PENDING, to: NOTIFIED, actor: creditor.id, notes: "aviso" },
        { from: NOTIFIED, to: PAID_UNDER_REVIEW, actor: debtor.id, notes: null },
        { from: PAID_UNDER_REVIEW, to: CALCULATED_PENDING, actor: admin.id, notes: "no llego el pago" },
        { from: CALCULATED_PENDING, to: NOTIFIED, actor: creditor.id, notes: null },
        { from: NOTIFIED, to: PAID_UNDER_REVIEW, actor: debtor.id, notes: null },
        { from: PAID_UNDER_REVIEW, to: VERIFIED_SETTLED, actor: creditor.id, notes: null },
    ]);
    await assert.rejects(run(creditor, CANCELLED), InvalidSettlementTransitionError);
    await assert.rejects(run(third, CANCELLED), ForbiddenError);
    assert.deepEqual(await house.history(settlement.id), before);
});

void test("R8: VERIFIED_SETTLED reduce el saldo del par en el monto de la liquidacion", async () => {
    const house = await settlementHousehold();
    await house.owe(100);
    const settlement = await house.seed(PAID_UNDER_REVIEW, 40);
    const verified = await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: settlement.id,
        target: VERIFIED_SETTLED,
    });
    assert.equal(verified.status, VERIFIED_SETTLED);
    assert.notEqual(verified.verifiedAt, null);
    assert.deepEqual(await house.balance(), [60]);
});

void test("R8: sin deuda o con deuda insuficiente responde 409 y deja estado, saldo e historial intactos", async () => {
    const house = await settlementHousehold();
    const noDebt = await house.seed(PAID_UNDER_REVIEW, 40);
    await assert.rejects(
        house.transition.execute({
            context: house.people.creditor.context,
            settlementId: noDebt.id,
            target: VERIFIED_SETTLED,
        }),
        NoBalanceToSettleError,
    );
    await house.owe(60);
    const tooMuch = await house.seed(PAID_UNDER_REVIEW, 100);
    await assert.rejects(
        house.transition.execute({
            context: house.people.creditor.context,
            settlementId: tooMuch.id,
            target: VERIFIED_SETTLED,
        }),
        SettlementExceedsDebtError,
    );
    assert.equal((await house.repos.settlementRepository.findById(tooMuch.id))?.status, PAID_UNDER_REVIEW);
    assert.deepEqual(await house.balance(), [60]);
    assert.deepEqual(await house.history(tooMuch.id), []);
    await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: tooMuch.id,
        target: CANCELLED,
    });
    assert.equal((await house.repos.settlementRepository.findById(tooMuch.id))?.status, CANCELLED);
});

void test("R8: las demas transiciones no tocan los saldos", async () => {
    const house = await settlementHousehold();
    await house.owe(100);
    const steps: [SettlementStatus, keyof SettlementHousehold["people"], SettlementStatus][] = [
        [CALCULATED_PENDING, "creditor", NOTIFIED],
        [NOTIFIED, "debtor", PAID_UNDER_REVIEW],
        [PAID_UNDER_REVIEW, "creditor", CALCULATED_PENDING],
        [CALCULATED_PENDING, "creditor", CANCELLED],
        [NOTIFIED, "creditor", CANCELLED],
        [PAID_UNDER_REVIEW, "creditor", CANCELLED],
    ];
    for (const [from, who, to] of steps) {
        const settlement = await house.seed(from, 40);
        await house.transition.execute({ context: house.people[who].context, settlementId: settlement.id, target: to });
        assert.deepEqual(await house.balance(), [100], `${from} -> ${to}`);
    }
});

void test("R9: el hogar se bloquea antes de leer el saldo, guardar o escribir el historial y la liquidacion se relee tras el bloqueo", async () => {
    const house = await settlementHousehold();
    await house.owe(100);
    const settlement = await house.seed(PAID_UNDER_REVIEW, 40);
    const events: string[] = [];
    const balances = house.repos.crossBalanceRepository;
    const spiedLedger = new CrossBalanceLedger({
        findByGroup: (groupId) => balances.findByGroup(groupId),
        lockGroup: async () => {
            events.push("lock");
            await balances.lockGroup();
        },
        findPairsForUpdate: (groupId, pairs) => {
            events.push("read-pair");
            return balances.findPairsForUpdate(groupId, pairs);
        },
        applyDeltas: async (groupId, deltas) => {
            events.push("apply");
            await balances.applyDeltas(groupId, deltas);
        },
    });
    const settlements: ISettlementRepository = {
        findById: (id, options) => {
            events.push("find");
            return house.repos.settlementRepository.findById(id, options);
        },
        search: (query) => house.repos.settlementRepository.search(query),
        findVerifiedByGroup: (groupId) => house.repos.settlementRepository.findVerifiedByGroup(groupId),
        save: async (entry) => {
            events.push("save");
            await house.repos.settlementRepository.save(entry);
        },
        softDelete: (id, at) => house.repos.settlementRepository.softDelete(id, at),
    };
    const history = {
        append: async (entry: Parameters<typeof house.repos.settlementHistoryRepository.append>[0]) => {
            events.push("append");
            await house.repos.settlementHistoryRepository.append(entry);
        },
        findBySettlement: (id: string) => house.repos.settlementHistoryRepository.findBySettlement(id),
        findById: (id: string) => house.repos.settlementHistoryRepository.findById(id),
        findCreatedBetween: (after: Date, before: Date) =>
            house.repos.settlementHistoryRepository.findCreatedBetween(after, before),
    };
    await house
        .transitioner({ settlements, history, ledger: spiedLedger })
        .execute({ context: house.people.creditor.context, settlementId: settlement.id, target: VERIFIED_SETTLED });
    assert.deepEqual(events, ["find", "lock", "find", "read-pair", "apply", "save", "append"]);
});

void test("R12/R13: CreateSettlement deja la entrada de creacion con el autor", async () => {
    const house = await settlementHousehold();
    const { repos, people, group } = house;
    const create = new CreateSettlement(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        repos.unitOfWork,
        new CrossBalanceLedger(repos.crossBalanceRepository),
    );
    const settlement = await create.execute({
        context: people.admin.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 50,
    });
    assert.deepEqual(await house.history(settlement.id), [
        { from: null, to: CALCULATED_PENDING, actor: people.admin.id, notes: null },
    ]);
});

void test("R13: SettleDebt deja la entrada VERIFIED_SETTLED y esa liquidacion no admite mas transiciones", async () => {
    const house = await settlementHousehold();
    const { repos, people, group } = house;
    await house.owe(100);
    const settle = new SettleDebt(
        repos.groupRepository,
        repos.groupMembershipRepository,
        repos.settlementRepository,
        repos.settlementHistoryRepository,
        house.ledger,
        repos.unitOfWork,
    );
    const { settlement } = await settle.execute({
        context: people.debtor.context,
        groupId: group.id,
        fromUserId: people.debtor.id,
        toUserId: people.creditor.id,
        amountInCents: 40,
    });
    assert.deepEqual(await house.history(settlement.id), [
        { from: null, to: VERIFIED_SETTLED, actor: people.debtor.id, notes: null },
    ]);
    for (const target of ALL) {
        await assert.rejects(
            house.transition.execute({ context: people.admin.context, settlementId: settlement.id, target }),
            InvalidSettlementTransitionError,
            target,
        );
    }
    assert.deepEqual(await house.balance(), [60]);
});

void test("R11: GetSettlementHistory permite leer a cualquier miembro, incluido el lector, y rechaza a ajenos", async () => {
    const house = await settlementHousehold();
    const settlement = await house.seed();
    await house.transition.execute({
        context: house.people.creditor.context,
        settlementId: settlement.id,
        target: NOTIFIED,
    });
    for (const who of ["reader", "third", "debtor"] as const) {
        const read = await house.historyReader.execute({
            context: house.people[who].context,
            settlementId: settlement.id,
        });
        assert.deepEqual(
            read.map((entry) => entry.toStatus),
            [NOTIFIED],
            who,
        );
    }
    for (const who of ["outsider", "globalReader", "globalAdmin"] as const) {
        await assert.rejects(
            house.historyReader.execute({ context: house.people[who].context, settlementId: settlement.id }),
            ForbiddenError,
            who,
        );
    }
    await house.repos.settlementRepository.softDelete(settlement.id, new Date());
    await assert.rejects(
        house.historyReader.execute({ context: house.people.reader.context, settlementId: settlement.id }),
        NotFoundError,
    );
});
