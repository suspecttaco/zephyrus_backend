import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { withReleaseNoteWorld } from "./support/release-note-support.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();

const ITEM = "/novedades/gestion/{id}";

void test("R19: las siete operaciones declaran tag, seguridad y códigos", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.path.startsWith("/novedades"));
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]),
        [
            ["get", "/novedades", "listReleaseNotes", "Novedades", false],
            ["get", "/novedades/pendientes", "listPendingReleaseNotes", "Novedades", false],
            ["put", "/novedades/vista", "markReleaseNotesSeen", "Novedades", false],
            ["get", "/novedades/gestion", "listManagedReleaseNotes", "Novedades", false],
            ["post", "/novedades/gestion", "createReleaseNote", "Novedades", false],
            ["patch", ITEM, "updateReleaseNote", "Novedades", false],
            ["delete", ITEM, "deleteReleaseNote", "Novedades", false],
        ],
    );
    assert.ok(doc.tags.some((tag) => tag.name === "Novedades"));
    const declared = (path: string, method: string): string => codes(doc.paths[path][method]).join(" ");
    assert.equal(declared("/novedades", "get"), "200 400 401 405");
    assert.equal(declared("/novedades/pendientes", "get"), "200 400 401 405");
    assert.equal(declared("/novedades/vista", "put"), "204 400 401 405 413 415");
    assert.equal(declared("/novedades/gestion", "get"), "200 400 401 403 405");
    assert.equal(declared("/novedades/gestion", "post"), "201 400 401 403 405 409 413 415 429");
    assert.equal(declared(ITEM, "patch"), "200 400 401 403 404 405 409 413 415 429");
    assert.equal(declared(ITEM, "delete"), "204 400 401 403 404 405 409 429");
});

void test("R2, R9, R19: los esquemas son estrictos, sin versión y sin datos de gestión para el usuario", () => {
    const { schemas } = doc.components;
    const keys = (name: string): string[] => Object.keys(schemas[name].properties as Json).sort();
    assert.deepEqual(keys("ReleaseNote"), ["date", "text"]);
    assert.deepEqual(keys("PendingReleaseNotes"), ["data", "through"]);
    assert.deepEqual(keys("ManagedReleaseNote"), [
        "announce",
        "createdAt",
        "date",
        "firstPublishedAt",
        "id",
        "status",
        "text",
        "updatedAt",
    ]);
    assert.deepEqual(keys("CreateReleaseNoteRequest"), ["announce", "date", "text"]);
    assert.deepEqual(keys("UpdateReleaseNoteRequest"), ["announce", "date", "status", "text"]);
    assert.deepEqual(keys("MarkReleaseNotesSeenRequest"), ["through"]);
    for (const name of ["CreateReleaseNoteRequest", "UpdateReleaseNoteRequest", "MarkReleaseNotesSeenRequest"]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
});

void test("R19: las respuestas reales y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withReleaseNoteWorld(async ({ ana, admin, create, update, remove, managed, history, pending, seen }) => {
            const body = { date: "2027-01-05", text: "Una" };
            const id = String((await create(admin, body)).body.id);
            await create(admin, body);
            await create(ana, body);
            await update(admin, id, { status: "PUBLISHED" });
            await update(admin, id, { announce: false });
            await remove(admin, id);
            await managed(admin);
            await history(ana);
            await pending(ana);
            await seen(ana, { through: "2027-01-10T12:00:00Z" });
            await update(admin, id, { status: "DRAFT" });
            await remove(admin, id);
            await remove(admin, id);
        });
    } finally {
        recorder.stop();
    }
    const responses = recorder.responses.filter((response) => response.path.includes("/novedades"));
    assert.deepEqual(
        responses.map((response) => validator.validate(response).status),
        ["201", "409", "403", "200", "409", "409", "200", "200", "200", "204", "200", "204", "404"],
    );
});
