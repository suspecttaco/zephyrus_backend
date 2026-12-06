import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { INVESTMENTS, withInvestmentWorld } from "./support/investment-http.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const investmentOperations = OPENAPI_OPERATIONS.filter((operation) => operation.tag === "Inversiones");
const key = (operation: { method: string; path: string }): string =>
    `${operation.method.toUpperCase()} ${operation.path}`;

void test("R17: el documento declara exactamente las siete operaciones de /inversiones, sin alias", () => {
    assert.deepEqual(investmentOperations.map(key).sort(), [
        "GET /inversiones",
        "GET /inversiones/{id}",
        "GET /inversiones/{id}/aportes",
        "GET /inversiones/{id}/rendimientos",
        "POST /inversiones",
        "POST /inversiones/{id}/aportes",
        "POST /inversiones/{id}/rendimientos",
    ]);
    assert.ok(doc.tags.some((tag) => tag.name === "Inversiones"));
    assert.ok(Object.keys(doc.paths).every((path) => !path.startsWith("/investments")));
    for (const operation of investmentOperations) {
        assert.equal(operation.public, false, key(operation));
        assert.deepEqual(doc.paths[operation.path][operation.method].security, [{ bearerAuth: [] }]);
    }
});

void test("R17: los codigos documentados de cada operacion son los observables", () => {
    const codes = (method: string, path: string): string[] =>
        Object.keys(doc.paths[path][method].responses as Json)
            .filter((code) => code !== "default")
            .sort();
    const read = ["200", "400", "401", "403", "404", "405"];
    assert.deepEqual(codes("get", "/inversiones"), read);
    assert.deepEqual(codes("get", "/inversiones/{id}/aportes"), read);
    assert.deepEqual(codes("get", "/inversiones/{id}/rendimientos"), read);
    assert.deepEqual(codes("get", "/inversiones/{id}"), read);
    assert.deepEqual(codes("post", "/inversiones"), ["201", "400", "401", "403", "405", "413", "415", "422"]);
    assert.deepEqual(codes("post", "/inversiones/{id}/aportes"), [
        "201",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
        "422",
    ]);
    assert.deepEqual(codes("post", "/inversiones/{id}/rendimientos"), [
        "201",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
    ]);
});

void test("R17: los esquemas existen, los de entrada rechazan propiedades extra y los resultados no exponen la cuenta", () => {
    const { schemas } = doc.components;
    for (const name of [
        "Investment",
        "InvestmentPage",
        "CreateInvestmentRequest",
        "InvestmentContribution",
        "InvestmentContributionPage",
        "InvestmentContributionResult",
        "CreateInvestmentContributionRequest",
        "InvestmentReturn",
        "InvestmentReturnPage",
        "InvestmentReturnResult",
        "CreateInvestmentReturnRequest",
    ]) {
        assert.ok(schemas[name], name);
    }
    for (const name of [
        "CreateInvestmentRequest",
        "CreateInvestmentContributionRequest",
        "CreateInvestmentReturnRequest",
    ]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
    assert.deepEqual((schemas.CreateInvestmentRequest.required as string[]).sort(), ["groupId", "name"]);
    assert.deepEqual((schemas.CreateInvestmentContributionRequest.required as string[]).sort(), [
        "accountId",
        "amountInCents",
    ]);
    assert.deepEqual(schemas.CreateInvestmentReturnRequest.required, ["amountInCents"]);
    assert.deepEqual(Object.keys(schemas.InvestmentContributionResult.properties as Json).sort(), [
        "amountInCents",
        "createdAt",
        "groupId",
        "id",
        "investedInCents",
        "investmentId",
        "userId",
    ]);
    assert.deepEqual(Object.keys(schemas.InvestmentReturnResult.properties as Json).sort(), [
        "amountInCents",
        "createdAt",
        "description",
        "groupId",
        "id",
        "investmentId",
        "registeredBy",
        "totalReturnInCents",
    ]);
});

void test("R17: las respuestas reales de cada ruta, incluidos aportes y rendimientos, cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withInvestmentWorld(async (world, app) => {
            const id = String((await world.investment({ expectedReturn: 3.5 })).id);
            const account = await world.account(world.beto, 1000);
            await world.list(world.ana);
            await world.get(world.beto, id);
            await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 400 });
            await world.contributions(world.beto, id);
            await world.registerReturn(world.ana, id, { amountInCents: -60, description: "comision" });
            await world.returns(world.beto, id);
            await app.call("POST", INVESTMENTS, world.ajeno, {});
        });
    } finally {
        recorder.stop();
    }
    const ok = new Set<string>();
    for (const response of recorder.responses) {
        const result = validator.validate(response);
        if (result.status.startsWith("2")) ok.add(result.key);
    }
    assert.deepEqual(
        [...ok].filter((entry) => entry.includes("/inversiones")).sort(),
        investmentOperations.map(key).sort(),
    );
});
