import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CreateReleaseNote } from "../src/application/use-cases/release-notes/create-release-note.js";
import { DeleteReleaseNote } from "../src/application/use-cases/release-notes/delete-release-note.js";
import { ListManagedReleaseNotes } from "../src/application/use-cases/release-notes/list-managed-release-notes.js";
import { ListPendingReleaseNotes } from "../src/application/use-cases/release-notes/list-pending-release-notes.js";
import { ListReleaseNotes } from "../src/application/use-cases/release-notes/list-release-notes.js";
import { MarkReleaseNotesSeen } from "../src/application/use-cases/release-notes/mark-release-notes-seen.js";
import { UpdateReleaseNote } from "../src/application/use-cases/release-notes/update-release-note.js";
import { civilToIso } from "../src/domain/civil-date.js";
import { User } from "../src/domain/entities/user.js";
import { ReleaseNoteStatus, UserRole } from "../src/domain/enums.js";
import {
    FieldValidationError,
    ForbiddenError,
    NotFoundError,
    ReleaseNoteConflictError,
    UnauthenticatedError,
} from "../src/domain/errors.js";
import { Email } from "../src/domain/value-objects/email.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { captureConsole } from "./support/auth-support.js";
import { day } from "./support/release-note-support.js";

const ADMIN_ID = "99999999-9999-4999-8999-999999999999";
const admin = { ownerUserId: ADMIN_ID, role: UserRole.SYSTEM_ADMIN };
const PAGE = { page: 1, limit: 50 } as const;

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const clock = { at: new Date("2027-01-10T12:00:00.000Z") };
    const deps = { notes: repos.releaseNoteRepository, unitOfWork: repos.unitOfWork, now: () => clock.at };
    const create = new CreateReleaseNote(deps);
    const update = new UpdateReleaseNote(deps);
    const remove = new DeleteReleaseNote({ ...deps, notifications: repos.notificationRepository });
    const list = new ListReleaseNotes(repos.releaseNoteRepository);
    const managed = new ListManagedReleaseNotes(repos.releaseNoteRepository);
    const pending = new ListPendingReleaseNotes(repos.releaseNoteRepository, repos.userRepository);
    const mark = new MarkReleaseNotesSeen({ ...deps, users: repos.userRepository });

    const account = async (createdAt: string, role = UserRole.MEMBER) => {
        const id = randomUUID();
        await repos.userRepository.save(
            User.restore({
                id,
                email: Email.create(`${id.slice(0, 8)}@example.test`),
                passwordHash: "x",
                name: "Ana",
                role,
                createdAt: new Date(createdAt),
            }),
        );
        return { ownerUserId: id, role };
    };
    const publish = async (date: string, announce = true) => {
        const note = await create.execute({ context: admin, date: day(date), text: `Nota ${date}`, announce });
        clock.at = new Date(clock.at.getTime() + 60_000);
        return update.execute({ context: admin, noteId: note.id, changes: { status: ReleaseNoteStatus.PUBLISHED } });
    };
    const pendingDates = async (context: Awaited<ReturnType<typeof account>>) => {
        const result = await pending.execute({ context });
        return result.notes.map((note) => civilToIso(note.date));
    };
    const seeAll = async (context: Awaited<ReturnType<typeof account>>) => {
        const { through } = await pending.execute({ context });
        assert.ok(through);
        await mark.execute({ context, through });
    };
    return {
        repos,
        clock,
        create,
        update,
        remove,
        list,
        managed,
        pending,
        mark,
        account,
        publish,
        pendingDates,
        seeAll,
    };
}

void test("R10, R13: solo queda pendiente lo publicado con aviso después de crear la cuenta", async () => {
    const w = world();
    const early = await w.account("2027-01-01T00:00:00.000Z");
    await w.publish("2027-01-02", false);
    await w.publish("2027-01-03");
    w.clock.at = new Date("2027-01-11T00:00:00.000Z");
    const late = await w.account("2027-01-11T00:00:00.000Z");

    assert.deepEqual(await w.pendingDates(early), ["2027-01-03"]);
    assert.deepEqual(await w.pending.execute({ context: late }), { notes: [], through: null });
    const history = await w.list.execute({ context: late, query: PAGE });
    assert.equal(history.total, 2);

    await w.publish("2027-01-09");
    assert.deepEqual(await w.pendingDates(late), ["2027-01-09"]);
});

void test("R12: corregir, mover, retirar o republicar no vuelve a avisar; una primera publicación antigua sí", async () => {
    const w = world();
    const ana = await w.account("2027-01-01T00:00:00.000Z");
    const note = await w.publish("2027-01-05");
    await w.seeAll(ana);
    const change = (changes: Parameters<typeof w.update.execute>[0]["changes"]) => {
        w.clock.at = new Date(w.clock.at.getTime() + 60_000);
        return w.update.execute({ context: admin, noteId: note.id, changes });
    };
    await change({ text: "Corregida" });
    await change({ date: day("2027-01-06") });
    await change({ status: ReleaseNoteStatus.DRAFT });
    assert.equal((await w.list.execute({ context: ana, query: PAGE })).total, 0);
    await change({ status: ReleaseNoteStatus.PUBLISHED });
    assert.deepEqual(await w.pendingDates(ana), []);

    await w.publish("2027-01-02");
    assert.deepEqual(await w.pendingDates(ana), ["2027-01-02"]);
});

void test("R10: devuelve 10 como máximo, la fecha más reciente primero, con through de todas", async () => {
    const w = world();
    const ana = await w.account("2027-01-01T00:00:00.000Z");
    const notes = [];
    for (let index = 12; index >= 1; index -= 1) {
        notes.push(await w.publish(`2027-01-${String(index).padStart(2, "0")}`));
    }
    const result = await w.pending.execute({ context: ana });
    assert.deepEqual(
        result.notes.map((note) => civilToIso(note.date).slice(-2)),
        ["12", "11", "10", "09", "08", "07", "06", "05", "04", "03"],
    );
    assert.deepEqual(result.through, notes.at(-1)?.firstPublishedAt);
    await w.seeAll(ana);
    assert.deepEqual(await w.pendingDates(ana), []);
});

void test("R11: marcar no retrocede y rechaza un instante futuro o una cuenta eliminada", async () => {
    const w = world();
    const ana = await w.account("2027-01-01T00:00:00.000Z", UserRole.READER);
    const through = new Date("2027-01-09T00:00:00.000Z");
    await w.mark.execute({ context: ana, through });
    await w.mark.execute({ context: ana, through: new Date("2027-01-02T00:00:00.000Z") });
    assert.deepEqual(await w.repos.releaseNoteRepository.findSeen(ana.ownerUserId), through);
    await w.mark.execute({ context: ana, through: w.clock.at });
    await assert.rejects(
        w.mark.execute({ context: ana, through: new Date(w.clock.at.getTime() + 1) }),
        (error: unknown) => error instanceof FieldValidationError && error.field === "through",
    );
    const ghost = { ownerUserId: randomUUID(), role: UserRole.MEMBER };
    await assert.rejects(w.mark.execute({ context: ghost, through }), UnauthenticatedError);
    await assert.rejects(w.pending.execute({ context: ghost }), UnauthenticatedError);
});

void test("R4, R6, R8: fecha ocupada, borrador inexistente y borrado de publicada", async () => {
    const w = world();
    const first = await w.create.execute({ context: admin, date: day("2027-01-05"), text: "Uno" });
    const taken = (error: unknown) => error instanceof ReleaseNoteConflictError && error.reason === "date_taken";
    await assert.rejects(w.create.execute({ context: admin, date: day("2027-01-05"), text: "Dos" }), taken);
    const second = await w.create.execute({ context: admin, date: day("2027-01-06"), text: "Dos" });
    await assert.rejects(
        w.update.execute({ context: admin, noteId: second.id, changes: { date: day("2027-01-05") } }),
        taken,
    );
    await w.update.execute({ context: admin, noteId: first.id, changes: { status: ReleaseNoteStatus.PUBLISHED } });
    await assert.rejects(w.remove.execute({ context: admin, noteId: first.id }), ReleaseNoteConflictError);
    await w.remove.execute({ context: admin, noteId: second.id });
    for (const noteId of [second.id, "no-es-uuid"]) {
        await assert.rejects(w.remove.execute({ context: admin, noteId }), NotFoundError);
        await assert.rejects(w.update.execute({ context: admin, noteId, changes: { text: "x" } }), NotFoundError);
    }
});

void test("R14: gestionar exige el permiso de administrador aunque se llame sin HTTP", async () => {
    const w = world();
    const member = await w.account("2027-01-01T00:00:00.000Z");
    const attempts = [
        () => w.create.execute({ context: member, date: day("2027-01-05"), text: "x" }),
        () => w.managed.execute({ context: member, query: PAGE }),
        () => w.update.execute({ context: member, noteId: randomUUID(), changes: { text: "x" } }),
        () => w.remove.execute({ context: member, noteId: randomUUID() }),
    ];
    for (const attempt of attempts) await assert.rejects(attempt, ForbiddenError);
});

void test("R17: cada escritura deja una línea con administrador, novedad, fecha y acción, sin el texto", async () => {
    const w = world();
    const capture = captureConsole();
    let id: string;
    try {
        const note = await w.create.execute({ context: admin, date: day("2027-01-05"), text: "SECRETO-DEL-TEXTO" });
        id = note.id;
        const change = (changes: Parameters<typeof w.update.execute>[0]["changes"]) =>
            w.update.execute({ context: admin, noteId: note.id, changes });
        await change({ text: "OTRO-SECRETO", status: ReleaseNoteStatus.PUBLISHED });
        await change({ text: "OTRO-SECRETO" });
        await change({ status: ReleaseNoteStatus.DRAFT });
        await w.remove.execute({ context: admin, noteId: note.id });
    } finally {
        capture.restore();
    }
    const output = capture.output();
    assert.doesNotMatch(output, /SECRETO/);
    const lines = output
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter((line) => line.event === "release_note_changed");
    assert.deepEqual(
        lines.map((line) => [line.adminId, line.releaseNoteId, line.date, line.action]),
        ["created", "updated", "published", "withdrawn", "deleted"].map((action) => [
            ADMIN_ID,
            id,
            "2027-01-05",
            action,
        ]),
    );
});
