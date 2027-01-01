import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { civilToIso } from "../../src/domain/civil-date.js";
import { Notification } from "../../src/domain/entities/notification.js";
import { ReleaseNoteStatus } from "../../src/domain/enums.js";
import { UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { day, newReleaseNote, publishedNote } from "../support/release-note-support.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const at = (dayOfMonth: number, hour = 0): string => new Date(Date.UTC(2027, 0, dayOfMonth, hour)).toISOString();
const PAGE = { page: 1, limit: 50 } as const;

export function defineReleaseNoteRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`release note repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R18: conserva todos los campos y busca por id y por fecha", () =>
            withRepos(async ({ releaseNoteRepository: notes, unitOfWork }) => {
                const draft = newReleaseNote({ text: "Ñandú 😀\n\t- viñeta <b>", announce: false });
                await notes.create(draft);
                assert.deepEqual((await notes.findById(draft.id))?.toProps(), draft.toProps());
                const locked = await unitOfWork.run(() => notes.findByIdForUpdate(draft.id));
                assert.deepEqual(locked?.toProps(), draft.toProps());
                assert.deepEqual((await notes.findByDate(draft.date))?.toProps(), draft.toProps());
                assert.equal(await notes.findByDate(day("2027-01-06")), null);
                assert.equal(await notes.findById(randomUUID()), null);
                assert.equal(await notes.findById("no-es-uuid"), null);
                const published = draft.apply({ status: ReleaseNoteStatus.PUBLISHED }, new Date(at(6)));
                await notes.save(published);
                assert.deepEqual((await notes.findById(draft.id))?.toProps(), published.toProps());
            }));

        void test("R4: la fecha es única al crear y al mover, y guardar no recrea lo borrado", () =>
            withRepos(async ({ releaseNoteRepository: notes }) => {
                const first = newReleaseNote();
                const second = newReleaseNote({ date: day("2027-01-06") });
                await notes.create(first);
                await notes.create(second);
                await assert.rejects(notes.create(newReleaseNote()), UniqueConstraintViolationError);
                await assert.rejects(
                    notes.save(second.apply({ date: first.date }, new Date(at(7)))),
                    UniqueConstraintViolationError,
                );
                await notes.delete(first.id);
                await notes.save(first);
                assert.equal(await notes.findById(first.id), null);
            }));

        void test("R5, R9: ordena por fecha, filtra por estado y pagina", () =>
            withRepos(async ({ releaseNoteRepository: notes }) => {
                const rows = [
                    publishedNote(at(9), { date: day("2027-01-02") }),
                    newReleaseNote({ date: day("2027-01-04") }),
                    publishedNote(at(8), { date: day("2027-01-03") }),
                    publishedNote(at(7), { date: day("2027-01-01") }),
                ];
                for (const row of rows) await notes.create(row);
                const datesOf = async (query: Parameters<typeof notes.search>[0]) => {
                    const page = await notes.search(query);
                    return [page.items.map((item) => civilToIso(item.date).slice(-2)), page.total];
                };
                assert.deepEqual(await datesOf(PAGE), [["04", "03", "02", "01"], 4]);
                assert.deepEqual(await datesOf({ ...PAGE, order: "asc" }), [["01", "02", "03", "04"], 4]);
                assert.deepEqual(await datesOf({ ...PAGE, status: ReleaseNoteStatus.PUBLISHED }), [
                    ["03", "02", "01"],
                    3,
                ]);
                assert.deepEqual(await datesOf({ ...PAGE, status: ReleaseNoteStatus.DRAFT }), [["04"], 1]);
                assert.deepEqual(await datesOf({ page: 2, limit: 3 }), [["01"], 4]);
            }));

        void test("R10: pendientes son las publicadas con aviso y posteriores, con through de todas", () =>
            withRepos(async ({ releaseNoteRepository: notes }) => {
                // La de fecha más antigua se publica la última: through debe salir de ella aunque no entre en el límite.
                await notes.create(publishedNote(at(20), { date: day("2027-01-01") }));
                await notes.create(publishedNote(at(12), { date: day("2027-01-02") }));
                await notes.create(publishedNote(at(13), { date: day("2027-01-03") }));
                await notes.create(publishedNote(at(25), { date: day("2027-01-04"), announce: false }));
                await notes.create(newReleaseNote({ date: day("2027-01-05") }));
                const datesOf = async (after: string, limit: number) => {
                    const found = await notes.findPending({ after: new Date(after), limit });
                    const dates = found.notes.map((note) => civilToIso(note.date).slice(-2));
                    return [dates, found.through?.toISOString() ?? null];
                };
                assert.deepEqual(await datesOf(at(1), 10), [["03", "02", "01"], at(20)]);
                assert.deepEqual(await datesOf(at(1), 2), [["03", "02"], at(20)]);
                assert.deepEqual(await datesOf(at(12), 10), [["03", "01"], at(20)]);
                assert.deepEqual(await datesOf(at(20), 10), [[], null]);
            }));

        void test("R20, R26: sin notificación son las publicadas con aviso, posteriores y aún no avisadas a la cuenta", () =>
            withRepos(async ({ releaseNoteRepository: notes, notificationRepository: inbox }) => {
                const late = publishedNote(at(20), { date: day("2027-01-01") });
                const early = publishedNote(at(12), { date: day("2027-01-02") });
                await notes.create(late);
                await notes.create(early);
                await notes.create(publishedNote(at(25), { date: day("2027-01-04"), announce: false }));
                await notes.create(newReleaseNote({ date: day("2027-01-05") }));
                const idsOf = async (userId: string, after: string) =>
                    (await notes.findUnnotified(userId, new Date(after))).map((note) => note.id);
                assert.deepEqual(await idsOf(DEMO_USER_ID, at(1)), [early.id, late.id]);
                assert.deepEqual(await idsOf(DEMO_USER_ID, at(12)), [late.id]);
                await inbox.createMany([
                    Notification.createForReleaseNote({
                        id: randomUUID(),
                        userId: DEMO_USER_ID,
                        releaseNoteId: early.id,
                        publishedAt: new Date(at(12)),
                    }),
                ]);
                assert.deepEqual(await idsOf(DEMO_USER_ID, at(1)), [late.id]);
                assert.deepEqual(await idsOf(OTHER_USER_ID, at(1)), [early.id, late.id]);
            }));

        void test("R11: la marca solo avanza, es por cuenta y se borra con ella", () =>
            withRepos(async ({ releaseNoteRepository: notes }) => {
                assert.equal(await notes.findSeen(DEMO_USER_ID), null);
                await notes.advanceSeen(DEMO_USER_ID, new Date(at(10)));
                await notes.advanceSeen(DEMO_USER_ID, new Date(at(9)));
                assert.equal((await notes.findSeen(DEMO_USER_ID))?.toISOString(), at(10));
                await notes.advanceSeen(DEMO_USER_ID, new Date(at(11)));
                await notes.advanceSeen(OTHER_USER_ID, new Date(at(2)));
                assert.equal((await notes.findSeen(DEMO_USER_ID))?.toISOString(), at(11));
                await notes.deleteSeenByUser(DEMO_USER_ID);
                assert.equal(await notes.findSeen(DEMO_USER_ID), null);
                assert.equal((await notes.findSeen(OTHER_USER_ID))?.toISOString(), at(2));
            }));

        void test("R18: el rollback de la unidad de trabajo descarta la novedad y la marca", () =>
            withRepos(async ({ releaseNoteRepository: notes, unitOfWork }) => {
                const note = newReleaseNote();
                await assert.rejects(
                    unitOfWork.run(async () => {
                        await notes.create(note);
                        await notes.advanceSeen(DEMO_USER_ID, new Date(at(10)));
                        throw new Error("falla");
                    }),
                    /falla/,
                );
                assert.equal(await notes.findById(note.id), null);
                assert.equal(await notes.findSeen(DEMO_USER_ID), null);
            }));
    });
}
