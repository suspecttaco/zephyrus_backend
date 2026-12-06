import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { pairOf } from "../../src/domain/cross-balance-deltas.js";
import { User } from "../../src/domain/entities/user.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import {
    defineCrossBalanceRepositoryContract,
    defineCrossBalanceRollbackScenarios,
} from "../contracts/cross-balance-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineCrossBalanceRepositoryContract("postgres", () => createPostgresBackend(dataSource));
defineCrossBalanceRollbackScenarios("postgres", () => createPostgresBackend(dataSource));

const stored = async (): Promise<string[]> =>
    (
        await dataSource.query<{ monto_centavos: string }[]>(
            `SELECT monto_centavos FROM saldos_cruzados WHERE grupo_id = $1`,
            [DEMO_GROUP_ID],
        )
    ).map((row) => row.monto_centavos);

void test("R11: dos transacciones concurrentes sobre el mismo par que aplican +100 y +100 terminan en 200", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const delta = [pairOf(DEMO_USER_ID, OTHER_USER_ID, Money.fromCents(100))];
    let releaseFirst!: () => void;
    const firstMayCommit = new Promise<void>((resolve) => {
        releaseFirst = resolve;
    });
    let firstApplied!: () => void;
    const firstHasApplied = new Promise<void>((resolve) => {
        firstApplied = resolve;
    });

    const first = repos.unitOfWork.run(async () => {
        await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, delta);
        firstApplied();
        await firstMayCommit;
    });
    await firstHasApplied;
    const second = repos.unitOfWork.run(() => repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, delta));
    await new Promise((resolve) => setTimeout(resolve, 150));
    releaseFirst();
    await Promise.all([first, second]);

    assert.deepEqual(await stored(), ["200"]);
});

void test("R11: muchas transacciones concurrentes sobre pares solapados suman sin perder actualizaciones", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const third = randomUUID();
    await repos.userRepository.save(
        User.create({ id: third, email: "tercero@example.test", passwordHash: "x", name: "T" }),
    );
    const deltas = [
        pairOf(DEMO_USER_ID, OTHER_USER_ID, Money.fromCents(10)),
        pairOf(OTHER_USER_ID, third, Money.fromCents(5)),
    ];
    await Promise.all(
        Array.from({ length: 12 }, () =>
            repos.unitOfWork.run(() => repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, deltas)),
        ),
    );
    const rows = await repos.crossBalanceRepository.findByGroup(DEMO_GROUP_ID);
    assert.deepEqual(
        rows.map((row) => Math.abs(row.amount.amountInCents)).sort((a, b) => a - b),
        [60, 120],
    );
});

void test("R10: el orden del CHECK en la base coincide con la comparacion de cadenas en minusculas", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const ids = Array.from({ length: 8 }, () => randomUUID());
    for (const [index, id] of ids.entries()) {
        await repos.userRepository.save(
            User.create({ id, email: `u${String(index)}@example.test`, passwordHash: "x", name: `U${String(index)}` }),
        );
    }
    const deltas = [];
    for (const left of ids) {
        for (const right of ids) {
            if (left !== right) deltas.push(pairOf(left, right, Money.fromCents(1)));
        }
    }
    const merged = deltas.filter(
        (delta, index, all) =>
            all.findIndex((other) => other.userAId === delta.userAId && other.userBId === delta.userBId) === index,
    );
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, merged);
    const rows = await dataSource.query<{ usuario_a_id: string; usuario_b_id: string }[]>(
        `SELECT usuario_a_id, usuario_b_id FROM saldos_cruzados WHERE grupo_id = $1`,
        [DEMO_GROUP_ID],
    );
    assert.equal(rows.length, (ids.length * (ids.length - 1)) / 2);
    for (const row of rows) assert.ok(row.usuario_a_id < row.usuario_b_id);
});

void test("R6: la transaccion real revierte las filas de saldo ya escritas y el fallo original se propaga", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
        pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(40)),
    ]);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.crossBalanceRepository.applyDeltas(DEMO_GROUP_ID, [
                pairOf(OTHER_USER_ID, DEMO_USER_ID, Money.fromCents(60)),
            ]);
            throw new Error("fallo posterior");
        }),
        /fallo posterior/,
    );
    assert.deepEqual(await stored(), ["-40"]);
});
