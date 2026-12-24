import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { newAccountToken } from "../../src/domain/entities/account-token.js";
import type { AccountTokenPurpose } from "../../src/domain/entities/account-token.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const START = new Date("2026-03-03T09:00:00.000Z");
const at = (minutes: number): Date => new Date(START.getTime() + minutes * 60_000);

let counter = 0;
function issue(purpose: AccountTokenPurpose, userId: string = DEMO_USER_ID, now: Date = START) {
    counter += 1;
    return newAccountToken({
        id: randomUUID(),
        userId,
        purpose,
        tokenHash: hashRefreshToken(`account-${String(counter)}`),
        email: "demo@example.test",
        now,
    });
}

export function defineAccountTokenRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`account token repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R9: conserva los campos, rechaza un hash repetido y no encuentra uno desconocido", () =>
            withRepos(async ({ accountTokenRepository: tokens }) => {
                const token = issue("verify_email");
                await tokens.insert(token);
                assert.deepEqual(await tokens.findByHash(token.tokenHash), token);
                assert.equal(await tokens.findByHash(hashRefreshToken("otro")), null);
                assert.equal(await tokens.findByHash("no-es-un-hash"), null);
                await assert.rejects(
                    tokens.insert({ ...issue("verify_email"), tokenHash: token.tokenHash }),
                    UniqueConstraintViolationError,
                );
            }));

        void test("R9: dos consumos concurrentes dan un solo ganador", () =>
            withRepos(async (repos) => {
                const tokens = repos.accountTokenRepository;
                const token = issue("reset_password");
                await tokens.insert(token);
                const consume = () =>
                    repos.unitOfWork.run(() => tokens.consume(token.tokenHash, "reset_password", at(1)));
                const results = await Promise.all([consume(), consume()]);
                const winners = results.filter((result) => result !== null);
                assert.equal(winners.length, 1);
                assert.deepEqual(winners[0].usedAt, at(1));
            }));

        void test("R8, R10: caducado o de otro propósito no se consume", () =>
            withRepos(async ({ accountTokenRepository: tokens }) => {
                const token = issue("reset_password");
                await tokens.insert(token);
                assert.equal(await tokens.consume(token.tokenHash, "verify_email", at(1)), null);
                assert.equal(await tokens.consume(token.tokenHash, "reset_password", at(30)), null);
                assert.ok(await tokens.consume(token.tokenHash, "reset_password", at(29)));
            }));

        void test("R7, R14: invalidar respeta usuario y propósito; borrar y purgar quitan filas", () =>
            withRepos(async ({ accountTokenRepository: tokens }) => {
                const reset = issue("reset_password");
                const verify = issue("verify_email");
                const foreign = issue("reset_password", OTHER_USER_ID);
                for (const token of [reset, verify, foreign]) await tokens.insert(token);
                await tokens.invalidate(DEMO_USER_ID, at(2), "reset_password");
                assert.deepEqual((await tokens.findByHash(reset.tokenHash))?.usedAt, at(2));
                assert.equal((await tokens.findByHash(verify.tokenHash))?.usedAt, null);
                assert.equal((await tokens.findByHash(foreign.tokenHash))?.usedAt, null);
                await tokens.invalidate(DEMO_USER_ID, at(3));
                assert.deepEqual((await tokens.findByHash(verify.tokenHash))?.usedAt, at(3));
                assert.equal(await tokens.deleteExpired(at(31), 50), 2);
                assert.equal(await tokens.findByHash(foreign.tokenHash), null);
                await tokens.deleteByUser(DEMO_USER_ID);
                assert.equal(await tokens.findByHash(verify.tokenHash), null);
            }));

        void test("R12: el rehash condicional no pisa una contraseña cambiada y las fechas nuevas se guardan", () =>
            withRepos(async (repos) => {
                const users = repos.userRepository;
                const before = await users.findById(DEMO_USER_ID);
                assert.ok(before);
                const changed = before.withNewPassword("hash-nuevo", at(5)).verifyEmail(at(6));
                await users.save(changed);
                assert.equal(await users.updatePasswordHash(DEMO_USER_ID, before.passwordHash, "rehash"), false);
                const stored = await repos.unitOfWork.run(() => users.findByIdForUpdate(DEMO_USER_ID));
                assert.equal(stored?.passwordHash, "hash-nuevo");
                assert.deepEqual(stored.credentialsChangedAt, at(5));
                assert.deepEqual(stored.emailVerifiedAt, at(6));
                assert.equal(await users.updatePasswordHash(DEMO_USER_ID, "hash-nuevo", "rehash"), true);
                assert.equal((await users.findById(DEMO_USER_ID))?.passwordHash, "rehash");
            }));
    });
}
