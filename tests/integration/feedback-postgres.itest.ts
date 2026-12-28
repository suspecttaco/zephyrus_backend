import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { FeedbackStatus } from "../../src/domain/enums.js";
import { UnauthenticatedError } from "../../src/domain/errors.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { toFeedbackRow } from "../../src/infrastructure/postgres/row-mappers.js";
import { feedbackSchema } from "../../src/infrastructure/postgres/schemas/index.js";
import { defineFeedbackRepositoryContract } from "../contracts/feedback-repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { newFeedback } from "../support/feedback-support.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const NAME = "CreateUserFeedback1793788920000";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineFeedbackRepositoryContract("postgres", () => createPostgresBackend(dataSource));

void test("R13: los CHECK de tipo y estado rechazan valores desconocidos", async () => {
    await createPostgresBackend(dataSource);
    const row = toFeedbackRow(newFeedback({ userId: DEMO_USER_ID }));
    for (const [constraint, overrides] of [
        ["ck_comentarios_usuario_tipo", { tipo: "QUESTION" }],
        ["ck_comentarios_usuario_estado", { estado: "DONE" }],
    ] as const) {
        await assert.rejects(
            () => dataSource.getRepository(feedbackSchema).insert({ ...row, ...overrides }),
            (error) => {
                const cause = (translatePersistenceError(error) as Error).cause as { constraint: string | null };
                return cause.constraint === constraint;
            },
        );
    }
});

void test("R12: no se puede insertar a nombre de una cuenta eliminada", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    await dataSource.query(`UPDATE users SET deleted_at = now() WHERE id = $1`, [DEMO_USER_ID]);
    await assert.rejects(
        () => repos.feedbackRepository.create(newFeedback({ userId: DEMO_USER_ID })),
        UnauthenticatedError,
    );
    assert.equal((await repos.feedbackRepository.search({ page: 1, limit: 1, status: FeedbackStatus.NEW })).total, 0);
});

void test("R13: la migración sube y baja", async () => {
    const position = migrations.findIndex((migration) => new migration().name === NAME);
    const current = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, position + 1) });
    const tables = () =>
        current.query<unknown[]>(`SELECT 1 FROM information_schema.tables WHERE table_name = 'comentarios_usuario'`);
    try {
        await migrateToLatest(current);
        assert.equal((await tables()).length, 1);
        assert.equal(await revertLastMigration(current), NAME);
        assert.equal((await tables()).length, 0);
        assert.deepEqual(await migrateToLatest(current), [NAME]);
    } finally {
        await current.destroy();
    }
});
