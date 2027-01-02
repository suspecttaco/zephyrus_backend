import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { withContactWorld } from "./support/contact-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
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

void test("R15: el documento declara las siete operaciones de contactos con tag, seguridad y codigos observables", () => {
    const operations = OPENAPI_OPERATIONS.filter(
        (entry) => entry.path.startsWith("/contactos") && entry.tag === "Contactos",
    );
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]),
        [
            ["get", "/contactos", "listContacts", "Contactos", false],
            ["post", "/contactos", "createContact", "Contactos", false],
            ["get", "/contactos/{id}", "getContact", "Contactos", false],
            ["patch", "/contactos/{id}", "updateContact", "Contactos", false],
            ["delete", "/contactos/{id}", "deleteContact", "Contactos", false],
            ["post", "/contactos/{id}/archivar", "archiveContact", "Contactos", false],
            ["post", "/contactos/{id}/restaurar", "restoreContact", "Contactos", false],
        ],
    );
    assert.ok(doc.tags.some((tag) => tag.name === "Contactos"));
    for (const entry of operations) {
        const item = doc.paths[entry.path][entry.method];
        assert.deepEqual(item.security, [{ bearerAuth: [] }], entry.operationId);
    }
    assert.deepEqual(codes(doc.paths["/contactos"].post), ["201", "400", "401", "403", "405", "409", "413", "415"]);
    assert.deepEqual(codes(doc.paths["/contactos/{id}"].delete), ["204", "400", "401", "403", "404", "405", "409"]);
});

void test("R15: los esquemas de contacto son estrictos y declaran la forma exacta", () => {
    const { schemas } = doc.components;
    assert.equal(schemas.CreateContactRequest.additionalProperties, false);
    assert.deepEqual(schemas.CreateContactRequest.required, ["name"]);
    assert.equal(schemas.UpdateContactRequest.additionalProperties, false);
    assert.deepEqual((schemas.Contact.required as string[]).sort(), [
        "archived",
        "archivedAt",
        "createdAt",
        "email",
        "id",
        "name",
        "updatedAt",
    ]);
    assert.deepEqual((schemas.ContactPage.required as string[]).sort(), [
        "data",
        "limit",
        "page",
        "total",
        "totalPages",
    ]);
});

void test("R15: las respuestas reales de las siete operaciones y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withContactWorld(async (world) => {
            const id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
            await world.create(world.ana, { name: "Ana" });
            await world.list(world.ana);
            await world.get(world.ana, id);
            await world.get(world.beto, id);
            await world.patch(world.ana, id, { name: "Ana M" });
            await world.archive(world.ana, id);
            await world.restore(world.ana, id);
            await world.remove(world.ana, id);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/contactos"));
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["201", "409", "200", "200", "404", "200", "200", "200", "204"],
    );
});
