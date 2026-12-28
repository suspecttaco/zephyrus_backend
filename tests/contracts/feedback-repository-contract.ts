import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FeedbackStatus, FeedbackType } from "../../src/domain/enums.js";
import { newFeedback } from "../support/feedback-support.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 28, 10, minute));
const PAGE = { page: 1, limit: 50 } as const;

export function defineFeedbackRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`feedback repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R7, D4: conserva todos los campos, con y sin contexto", () =>
            withRepos(async ({ feedbackRepository }) => {
                const full = newFeedback({
                    userId: DEMO_USER_ID,
                    message: "Ñandú 😀\n\tsegunda línea",
                    page: "/cuentas",
                    appVersion: "2.0.0",
                    userAgent: "Mozilla/5.0",
                    screenWidth: 390,
                    screenHeight: 844,
                });
                const bare = newFeedback({ userId: DEMO_USER_ID });
                await feedbackRepository.create(full);
                await feedbackRepository.create(bare);
                assert.deepEqual((await feedbackRepository.findById(full.id))?.toProps(), full.toProps());
                assert.deepEqual((await feedbackRepository.findById(bare.id))?.toProps(), bare.toProps());
                assert.equal(await feedbackRepository.findById(randomUUID()), null);
                assert.equal(await feedbackRepository.findById("no-es-uuid"), null);
            }));

        void test("R6: ordena por creación con desempate por id, filtra y pagina", () =>
            withRepos(async ({ feedbackRepository }) => {
                const ids = [1, 2, 3, 4].map((n) => `00000000-0000-4000-8000-00000000000${String(n)}`);
                const rows = [
                    newFeedback({ id: ids[0], userId: DEMO_USER_ID, now: at(2) }),
                    newFeedback({ id: ids[1], userId: DEMO_USER_ID, now: at(1), type: FeedbackType.IDEA }),
                    newFeedback({ id: ids[2], userId: OTHER_USER_ID, now: at(1) }),
                    newFeedback({ id: ids[3], userId: OTHER_USER_ID, now: at(0) }),
                ];
                for (const row of rows) await feedbackRepository.create(row);
                await feedbackRepository.save(rows[3].withStatus(FeedbackStatus.READ, at(5)));
                const idsOf = async (query: Parameters<typeof feedbackRepository.search>[0]) => {
                    const page = await feedbackRepository.search(query);
                    return [page.items.map((item) => item.id), page.total];
                };
                assert.deepEqual(await idsOf(PAGE), [[ids[0], ids[2], ids[1], ids[3]], 4]);
                assert.deepEqual(await idsOf({ ...PAGE, order: "asc" }), [[ids[3], ids[1], ids[2], ids[0]], 4]);
                assert.deepEqual(await idsOf({ page: 2, limit: 3 }), [[ids[3]], 4]);
                assert.deepEqual(await idsOf({ ...PAGE, status: FeedbackStatus.READ }), [[ids[3]], 1]);
                assert.deepEqual(await idsOf({ ...PAGE, type: FeedbackType.IDEA }), [[ids[1]], 1]);
                assert.deepEqual(await idsOf({ ...PAGE, status: FeedbackStatus.READ, type: FeedbackType.IDEA }), [
                    [],
                    0,
                ]);
            }));

        void test("R8, R12: save cambia solo el estado y no recrea lo borrado; deleteByUser borra lo propio", () =>
            withRepos(async ({ feedbackRepository }) => {
                const mine = newFeedback({ userId: DEMO_USER_ID });
                const theirs = newFeedback({ userId: OTHER_USER_ID });
                await feedbackRepository.create(mine);
                await feedbackRepository.create(theirs);
                const read = mine.withStatus(FeedbackStatus.READ, at(9));
                await feedbackRepository.save(read);
                assert.deepEqual((await feedbackRepository.findById(mine.id))?.toProps(), read.toProps());
                await feedbackRepository.deleteByUser(DEMO_USER_ID);
                await feedbackRepository.save(read);
                assert.equal(await feedbackRepository.findById(mine.id), null);
                assert.equal((await feedbackRepository.search(PAGE)).total, 1);
                await feedbackRepository.deleteByUser("no-es-uuid");
                assert.equal((await feedbackRepository.search(PAGE)).total, 1);
            }));
    });
}
