import { test } from "node:test";
import assert from "node:assert/strict";
import { civilToIso } from "../src/domain/civil-date.js";
import { RELEASE_NOTE_TEXT_MAX_LENGTH, ReleaseNote } from "../src/domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../src/domain/enums.js";
import { DomainValidationError, ReleaseNoteConflictError } from "../src/domain/errors.js";
import { day, newReleaseNote } from "./support/release-note-support.js";

const at = (hour: number): Date => new Date(Date.UTC(2027, 0, 6, hour));
const conflict = (reason: string) => (error: unknown) =>
    error instanceof ReleaseNoteConflictError && error.reason === reason;

void test("R1: nace como borrador con aviso por omisión y sin primera publicación", () => {
    const note = newReleaseNote();
    assert.deepEqual([note.status, note.announce, note.firstPublishedAt], ["DRAFT", true, null]);
    assert.equal(newReleaseNote({ announce: false }).announce, false);
});

void test("R3: el texto mide de 1 a 4000 caracteres al crear y al corregir", () => {
    const longest = "a".repeat(RELEASE_NOTE_TEXT_MAX_LENGTH);
    assert.equal(newReleaseNote({ text: longest }).text.length, 4000);
    for (const text of ["", `${longest}a`]) {
        assert.throws(() => newReleaseNote({ text }), DomainValidationError);
        assert.throws(() => newReleaseNote().apply({ text }, at(1)), DomainValidationError);
    }
});

void test("R7: la primera publicación fija firstPublishedAt y retirar o republicar no lo cambia", () => {
    const published = newReleaseNote().apply({ status: ReleaseNoteStatus.PUBLISHED }, at(1));
    const withdrawn = published.apply({ status: ReleaseNoteStatus.DRAFT }, at(2));
    const again = withdrawn.apply({ status: ReleaseNoteStatus.PUBLISHED }, at(3));
    assert.deepEqual(published.firstPublishedAt, at(1));
    assert.equal(withdrawn.status, "DRAFT");
    assert.deepEqual([withdrawn.firstPublishedAt, again.firstPublishedAt, again.updatedAt], [at(1), at(1), at(3)]);
});

void test("R7: announce se puede cambiar hasta la primera publicación y después responde conflicto", () => {
    const draft = newReleaseNote();
    const silent = draft.apply({ announce: false, status: ReleaseNoteStatus.PUBLISHED }, at(1));
    assert.equal(silent.announce, false);
    assert.throws(() => silent.apply({ announce: true }, at(2)), conflict("announce_locked"));
    const withdrawn = silent.apply({ status: ReleaseNoteStatus.DRAFT }, at(2));
    assert.throws(() => withdrawn.apply({ announce: true }, at(3)), conflict("announce_locked"));
    assert.equal(silent.apply({ announce: false }, at(3)), silent);
});

void test("R6: date y text se corrigen en cualquier estado y sin cambios devuelve la misma instancia", () => {
    const published = newReleaseNote().apply({ status: ReleaseNoteStatus.PUBLISHED }, at(1));
    const moved = published.apply({ date: day("2027-01-07"), text: "Corregido" }, at(2));
    assert.deepEqual([civilToIso(moved.date), moved.text, moved.status], ["2027-01-07", "Corregido", "PUBLISHED"]);
    assert.equal(
        moved.apply({ date: day("2027-01-07"), text: "Corregido", status: ReleaseNoteStatus.PUBLISHED }, at(3)),
        moved,
    );
});

void test("R8: solo un borrador se puede borrar", () => {
    const draft = newReleaseNote();
    draft.assertDeletable();
    const published = draft.apply({ status: ReleaseNoteStatus.PUBLISHED }, at(1));
    assert.throws(() => {
        published.assertDeletable();
    }, conflict("published"));
});

void test("R2: la novedad se identifica por su fecha y no guarda versión", () => {
    const note = newReleaseNote();
    assert.deepEqual(Object.keys(ReleaseNote.restore(note.toProps()).toProps()).sort(), [
        "announce",
        "createdAt",
        "date",
        "firstPublishedAt",
        "id",
        "status",
        "text",
        "updatedAt",
    ]);
});
