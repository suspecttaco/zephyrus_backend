import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { withFeedbackWorld } from "./support/feedback-support.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json>; responses: Record<string, Json> };
    tags: { name: string }[];
};

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();

void test("R14: las tres operaciones declaran tag, seguridad, códigos y Retry-After", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.path.startsWith("/comentarios"));
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]),
        [
            ["post", "/comentarios", "sendFeedback", "Comentarios", false],
            ["get", "/comentarios", "listFeedback", "Comentarios", false],
            ["patch", "/comentarios/{id}", "updateFeedbackStatus", "Comentarios", false],
        ],
    );
    assert.ok(doc.tags.some((tag) => tag.name === "Comentarios"));
    assert.deepEqual(codes(doc.paths["/comentarios"].post), ["201", "400", "401", "405", "413", "415", "429"]);
    assert.deepEqual(codes(doc.paths["/comentarios"].get), ["200", "400", "401", "403", "405"]);
    assert.deepEqual(codes(doc.paths["/comentarios/{id}"].patch), [
        "200",
        "400",
        "401",
        "403",
        "404",
        "405",
        "413",
        "415",
    ]);
    assert.ok((doc.components.responses.TooManyRequests.headers as Json)["Retry-After"]);
});

void test("R14: los esquemas son estrictos y declaran los límites", () => {
    const { schemas } = doc.components;
    const send = schemas.SendFeedbackRequest;
    assert.equal(send.additionalProperties, false);
    assert.deepEqual(send.required, ["type", "message"]);
    const props = send.properties as Record<string, Json>;
    assert.deepEqual([props.message.minLength, props.message.maxLength], [10, 2000]);
    assert.equal(props.page.maxLength, 200);
    assert.equal(props.appVersion.maxLength, 20);
    assert.deepEqual([props.screenWidth.minimum, props.screenWidth.maximum], [1, 10_000]);
    assert.equal(schemas.UpdateFeedbackStatusRequest.additionalProperties, false);
    assert.deepEqual((schemas.Feedback.required as string[]).sort(), [
        "appVersion",
        "author",
        "createdAt",
        "id",
        "message",
        "page",
        "screenHeight",
        "screenWidth",
        "status",
        "statusChangedAt",
        "type",
        "userAgent",
    ]);
});

void test("R14: las respuestas reales y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withFeedbackWorld(async ({ ana, admin, send, list, mark }) => {
            const body = { type: "BUG", message: "Algo falla al guardar", page: "/cuentas", screenWidth: 390 };
            const id = String((await send(ana, body)).body.id);
            await send(ana, { type: "BUG" });
            await list(admin);
            await list(ana);
            await mark(admin, id, { status: "READ" });
            await mark(admin, "no-es-uuid", { status: "READ" });
            for (let index = 0; index < 5; index += 1) await send(ana, body);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/comentarios"));
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["201", "400", "200", "403", "200", "404", "201", "201", "201", "201", "429"],
    );
});
