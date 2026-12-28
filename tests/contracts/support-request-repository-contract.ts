import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SupportRequest } from "../../src/domain/entities/support-request.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 28, 10, minute));
const PAGE = { page: 1, limit: 50 } as const;

export const supportLink = (userId: string, minute: number, requestedBy: string = OTHER_USER_ID): SupportRequest =>
    SupportRequest.passwordLink({
        id: randomUUID(),
        userId,
        requestedBy,
        reason: "Motivo de prueba",
        previousEmail: "antes@example.test",
        now: at(minute),
    });

export const supportChange = (userId: string, minute: number, requestedBy: string = OTHER_USER_ID): SupportRequest =>
    SupportRequest.emailChange({
        id: randomUUID(),
        userId,
        requestedBy,
        reason: "Motivo de prueba",
        previousEmail: "antes@example.test",
        newEmail: "despues@example.test",
        now: at(minute),
    });

export function defineSupportRequestRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`support request repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R24, R27: conserva todos los campos en cada estado", () =>
            withRepos(async ({ supportRequestRepository: requests }) => {
                const created = supportChange(DEMO_USER_ID, 0);
                await requests.insert(created);
                assert.deepEqual((await requests.findById(created.id))?.toProps(), created.toProps());
                const notified = created.confirm(at(1)).claimDelivery(at(1)).delivered(at(2));
                await requests.save(notified);
                assert.deepEqual((await requests.findById(created.id))?.toProps(), notified.toProps());
                const applied = notified.apply(new Date(at(2).getTime() + 86_400_000), true);
                await requests.save(applied);
                assert.deepEqual((await requests.findById(created.id))?.toProps(), applied.toProps());
                const cancelled = notified.cancel("OLD_EMAIL", at(3));
                await requests.save(cancelled);
                assert.deepEqual((await requests.findById(created.id))?.toProps(), cancelled.toProps());
                assert.equal(await requests.findById(randomUUID()), null);
                assert.equal(await requests.findById("no-es-uuid"), null);
            }));

        void test("R11: solo una solicitud de cambio abierta por cuenta", () =>
            withRepos(async ({ supportRequestRepository: requests }) => {
                const first = supportChange(DEMO_USER_ID, 0);
                await requests.insert(first);
                await assert.rejects(
                    () => requests.insert(supportChange(DEMO_USER_ID, 1)),
                    UniqueConstraintViolationError,
                );
                await requests.insert(supportLink(DEMO_USER_ID, 2));
                assert.equal((await requests.findOpenByUser(DEMO_USER_ID))?.id, first.id);
                await requests.save(first.cancel("ADMIN", at(3)));
                assert.equal(await requests.findOpenByUser(DEMO_USER_ID), null);
                await requests.insert(supportChange(DEMO_USER_ID, 4));
            }));

        void test("R19, R23: listDue devuelve lo vencido por su próximo intento", () =>
            withRepos(async ({ supportRequestRepository: requests }) => {
                const late = supportLink(DEMO_USER_ID, 5);
                const early = supportLink(DEMO_USER_ID, 1);
                const future = supportLink(DEMO_USER_ID, 30);
                const done = supportLink(DEMO_USER_ID, 2).delivered(at(3));
                for (const request of [late, early, future, done]) await requests.insert(request);
                const due = await requests.listDue(at(10), 10);
                assert.deepEqual(
                    due.map((request) => request.id),
                    [early.id, late.id],
                );
                assert.equal((await requests.listDue(at(10), 1)).length, 1);
            }));

        void test("R25: busca por cuenta y estado, las más recientes primero", () =>
            withRepos(async ({ supportRequestRepository: requests }) => {
                const old = supportLink(DEMO_USER_ID, 1);
                const open = supportChange(DEMO_USER_ID, 2);
                const theirs = supportLink(OTHER_USER_ID, 3, DEMO_USER_ID);
                for (const request of [old, open, theirs]) await requests.insert(request);
                const idsOf = async (query: Parameters<typeof requests.search>[0]) => {
                    const page = await requests.search(query);
                    return [page.items.map((item) => item.id), page.total];
                };
                assert.deepEqual(await idsOf(PAGE), [[theirs.id, open.id, old.id], 3]);
                assert.deepEqual(await idsOf({ ...PAGE, userId: DEMO_USER_ID }), [[open.id, old.id], 2]);
                assert.deepEqual(await idsOf({ ...PAGE, status: "PENDING" }), [[theirs.id, old.id], 2]);
                assert.deepEqual(await idsOf({ page: 2, limit: 2 }), [[old.id], 3]);
            }));

        void test("R9, R12: cuenta por cuenta o por solicitante desde una fecha; deleteByUser borra lo propio", () =>
            withRepos(async ({ supportRequestRepository: requests }) => {
                await requests.insert(supportLink(DEMO_USER_ID, 1));
                await requests.insert(supportLink(DEMO_USER_ID, 5));
                await requests.insert(supportChange(DEMO_USER_ID, 6));
                await requests.insert(supportLink(OTHER_USER_ID, 7, DEMO_USER_ID));
                assert.deepEqual(await requests.createdSince({ userId: DEMO_USER_ID }, "password_link", at(1)), [
                    at(5),
                ]);
                assert.deepEqual(await requests.createdSince({ requestedBy: OTHER_USER_ID }, "password_link", at(0)), [
                    at(1),
                    at(5),
                ]);
                await requests.deleteByUser(DEMO_USER_ID);
                assert.equal((await requests.search(PAGE)).total, 1);
                await requests.deleteByUser("no-es-uuid");
                assert.equal((await requests.search(PAGE)).total, 1);
            }));
    });
}
