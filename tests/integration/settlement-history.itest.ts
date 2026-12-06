import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import type { DataSource } from "typeorm";
import { SettlementStatus } from "../../src/domain/enums.js";
import { User } from "../../src/domain/entities/user.js";
import type { DomainError } from "../../src/domain/errors.js";
import { DataIntegrityError, ForeignKeyViolationError } from "../../src/domain/errors.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import {
    defineSettlementHistoryRepositoryContract,
    seedSettlement,
    transitionEntry,
} from "../contracts/settlement-history-contract.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineSettlementHistoryRepositoryContract("postgres", () => createPostgresBackend(dataSource));

async function expectDomainError(
    operation: Promise<unknown>,
    type: new (...args: never[]) => DomainError,
    constraint: string,
): Promise<void> {
    try {
        await operation;
    } catch (error) {
        assert.ok(error instanceof type, `expected ${type.name}, got ${inspect(error)}`);
        assert.equal((error as { cause?: { constraint?: string } }).cause?.constraint, constraint);
        return;
    }
    throw new assert.AssertionError({ message: `expected ${type.name} but nothing was thrown` });
}

const insertRaw = (settlementId: string, from: string | null, to: string, actor: string, notes: string | null) =>
    dataSource
        .query(
            `INSERT INTO liquidacion_historial (id, liquidacion_id, estado_anterior, estado_nuevo, actor_id, notas, creado_en)
             VALUES ($1, $2, $3, $4, $5, $6, now())`,
            [randomUUID(), settlementId, from, to, actor, notes],
        )
        .catch((error: unknown) => {
            throw translatePersistenceError(error);
        });

void test("R10: la base rechaza estados invalidos, mismo estado y notas vacias con su CHECK", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const settlement = await seedSettlement(repos);
    await expectDomainError(
        insertRaw(settlement.id, null, "CONFIRMADO", DEMO_USER_ID, null),
        DataIntegrityError,
        "ck_liquidacion_historial_estado_nuevo",
    );
    await expectDomainError(
        insertRaw(settlement.id, "CONFIRMADO", "NOTIFIED", DEMO_USER_ID, null),
        DataIntegrityError,
        "ck_liquidacion_historial_estado_anterior",
    );
    await expectDomainError(
        insertRaw(settlement.id, "NOTIFIED", "NOTIFIED", DEMO_USER_ID, null),
        DataIntegrityError,
        "ck_liquidacion_historial_cambio",
    );
    await expectDomainError(
        insertRaw(settlement.id, null, "NOTIFIED", DEMO_USER_ID, "   "),
        DataIntegrityError,
        "ck_liquidacion_historial_notas",
    );
    assert.deepEqual(await repos.settlementHistoryRepository.findBySettlement(settlement.id), []);
});

void test("R10: la entrada exige liquidacion y actor existentes y ambos quedan protegidos del borrado", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const settlement = await seedSettlement(repos);
    await expectDomainError(
        repos.settlementHistoryRepository.append(
            transitionEntry(randomUUID(), null, SettlementStatus.CALCULATED_PENDING),
        ),
        ForeignKeyViolationError,
        "fk_liquidacion_historial_liquidacion",
    );
    await expectDomainError(
        repos.settlementHistoryRepository.append(
            transitionEntry(settlement.id, null, SettlementStatus.CALCULATED_PENDING, { actorUserId: randomUUID() }),
        ),
        ForeignKeyViolationError,
        "fk_liquidacion_historial_actor",
    );
    await repos.settlementHistoryRepository.append(
        transitionEntry(settlement.id, null, SettlementStatus.CALCULATED_PENDING),
    );
    await expectDomainError(
        dataSource.query(`DELETE FROM liquidaciones WHERE id = $1`, [settlement.id]).catch((error: unknown) => {
            throw translatePersistenceError(error);
        }),
        ForeignKeyViolationError,
        "fk_liquidacion_historial_liquidacion",
    );
    const actor = User.create({ id: randomUUID(), email: "autor@example.test", passwordHash: "x", name: "Autor" });
    await repos.userRepository.save(actor);
    await repos.settlementHistoryRepository.append(
        transitionEntry(settlement.id, SettlementStatus.CALCULATED_PENDING, SettlementStatus.NOTIFIED, {
            actorUserId: actor.id,
        }),
    );
    await expectDomainError(
        repos.userRepository.delete(actor.id),
        ForeignKeyViolationError,
        "fk_liquidacion_historial_actor",
    );
});
