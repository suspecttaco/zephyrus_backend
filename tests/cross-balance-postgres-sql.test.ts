import { test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { pairOf } from "../src/domain/cross-balance-deltas.js";
import { Money } from "../src/domain/value-objects/money.js";
import { PostgresCrossBalanceRepository } from "../src/infrastructure/postgres/postgres-cross-balance-repository.js";
import { TransactionContext } from "../src/infrastructure/postgres/transaction-context.js";

const GROUP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LOW = "00000000-0000-4000-8000-000000000001";
const MID = "00000000-0000-4000-8000-000000000002";
const HIGH = "ffffffff-ffff-4fff-8fff-ffffffffffff";

function recordingRepository() {
    const calls: { sql: string; params: unknown[] }[] = [];
    const manager = {
        query: (sql: string, params: unknown[]) => {
            calls.push({ sql, params });
            return Promise.resolve([]);
        },
    };
    const context = new TransactionContext({ manager } as unknown as DataSource);
    return { repository: new PostgresCrossBalanceRepository(context), calls };
}

void test("R11: applyDeltas incrementa en SQL con ON CONFLICT y no lee antes de escribir", async () => {
    const { repository, calls } = recordingRepository();
    await repository.applyDeltas(GROUP, [pairOf(LOW, MID, Money.fromCents(100))]);
    assert.equal(calls.length, 1);
    const sql = calls[0].sql.replace(/\s+/g, " ");
    assert.match(sql, /^INSERT INTO "saldos_cruzados"/);
    assert.match(sql, /ON CONFLICT \("grupo_id", "usuario_a_id", "usuario_b_id"\)/);
    assert.match(sql, /"monto_centavos" = "saldos_cruzados"\."monto_centavos" \+ EXCLUDED\."monto_centavos"/);
    assert.doesNotMatch(sql, /SELECT/i);
    assert.deepEqual(calls[0].params.slice(0, 4), [GROUP, LOW, MID, 100]);
});

void test("R11: los deltas llegan a la base en orden ascendente de par aunque se entreguen desordenados", async () => {
    const { repository, calls } = recordingRepository();
    await repository.applyDeltas(GROUP, [
        pairOf(HIGH, MID, Money.fromCents(1)),
        pairOf(MID, LOW, Money.fromCents(2)),
        pairOf(LOW, HIGH, Money.fromCents(3)),
    ]);
    assert.deepEqual(
        calls.map((call) => [call.params[1], call.params[2]]),
        [
            [LOW, MID],
            [LOW, HIGH],
            [MID, HIGH],
        ],
    );
});

void test("R2: una lista vacia no emite ninguna consulta", async () => {
    const { repository, calls } = recordingRepository();
    await repository.applyDeltas(GROUP, []);
    assert.equal(calls.length, 0);
});

void test("R3: lockGroup emite SELECT ... FOR UPDATE parametrizado y un UUID invalido no consulta", async () => {
    const { repository, calls } = recordingRepository();
    await repository.lockGroup(GROUP);
    await repository.lockGroup("no-es-uuid");
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /^SELECT "id" FROM "grupos_hogar" WHERE "id" = \$1 FOR UPDATE$/);
    assert.deepEqual(calls[0].params, [GROUP]);
});

void test("R3: findPairsForUpdate ordena por par, bloquea con FOR UPDATE y no interpola valores", async () => {
    const { repository, calls } = recordingRepository();
    await repository.findPairsForUpdate(GROUP, [
        { userAId: LOW, userBId: MID },
        { userAId: MID, userBId: HIGH },
    ]);
    const sql = calls[0].sql;
    assert.match(sql, /IN \(\(\$2, \$3\), \(\$4, \$5\)\)/);
    assert.match(sql, /ORDER BY "usuario_a_id", "usuario_b_id" FOR UPDATE$/);
    assert.doesNotMatch(sql, new RegExp(LOW));
    assert.deepEqual(calls[0].params, [GROUP, LOW, MID, MID, HIGH]);
    await repository.findPairsForUpdate(GROUP, []);
    assert.equal(calls.length, 1);
});
