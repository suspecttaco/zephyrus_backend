import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { CURRENCIES, LOCALES, preferencesPath, withPreferencesWorld } from "./support/user-preferences-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
};

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();

void test("R18: el documento declara las cuatro operaciones con tag, seguridad y códigos observables", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) =>
        ["/usuarios/{id}/preferencias", "/monedas", "/locales"].includes(entry.path),
    );
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.public]),
        [
            ["get", "/usuarios/{id}/preferencias", "getUserPreferences", false],
            ["patch", "/usuarios/{id}/preferencias", "updateUserPreferences", false],
            ["get", "/monedas", "listCurrencies", false],
            ["get", "/locales", "listLocales", false],
        ],
    );
    for (const entry of operations) {
        assert.deepEqual(doc.paths[entry.path][entry.method].security, [{ bearerAuth: [] }], entry.operationId);
    }
    assert.deepEqual(codes(doc.paths["/usuarios/{id}/preferencias"].get), ["200", "400", "401", "404", "405"]);
    assert.deepEqual(codes(doc.paths["/usuarios/{id}/preferencias"].patch), [
        "200",
        "400",
        "401",
        "404",
        "405",
        "413",
        "415",
    ]);
    assert.deepEqual(codes(doc.paths["/monedas"].get), ["200", "400", "401", "405"]);
    assert.deepEqual(codes(doc.paths["/locales"].get), ["200", "400", "401", "405"]);
    assert.deepEqual(codes(doc.paths["/zonas-horarias"].get), ["200", "400", "401", "405"]);
});

void test("R18: los esquemas declaran la forma exacta, los catálogos cerrados y un PATCH estricto", () => {
    const { schemas } = doc.components;
    assert.deepEqual((schemas.UserPreferences.required as string[]).sort(), [
        "cardCutOffReminders",
        "cardPaymentReminders",
        "currency",
        "debtReminders",
        "installmentChargeReminders",
        "locale",
        "palette",
        "recurringPaymentReminders",
        "reminderLeadDays",
        "theme",
        "timeZone",
        "updatedAt",
        "userId",
    ]);
    const properties = schemas.UserPreferences.properties as Record<string, Json>;
    assert.deepEqual(properties.theme.enum, ["LIGHT", "DARK", "SYSTEM"]);
    assert.equal((properties.currency.enum as string[]).length, 15);
    assert.deepEqual(properties.locale.enum, ["en-GB", "en-US", "es-AR", "es-CO", "es-ES", "es-MX", "pt-BR"]);
    assert.equal(properties.updatedAt.nullable, true);
    assert.deepEqual(
        [properties.reminderLeadDays.type, properties.reminderLeadDays.minimum, properties.reminderLeadDays.maximum],
        ["integer", 0, 30],
    );
    for (const key of [
        "cardCutOffReminders",
        "cardPaymentReminders",
        "installmentChargeReminders",
        "recurringPaymentReminders",
        "debtReminders",
    ]) {
        assert.equal(properties[key].type, "boolean", key);
    }
    const palettes = ["BOSQUE", "MARINO", "ARCILLA", "CIRUELA"];
    assert.deepEqual(properties.palette.enum, palettes);
    assert.match(String(properties.palette.description), /presentación.*BOSQUE/);
    const patchPalette = (schemas.UpdateUserPreferences.properties as Record<string, Json>).palette;
    assert.match(JSON.stringify(patchPalette), /"nullable":true|"type":"null"/);
    for (const palette of palettes) assert.ok(JSON.stringify(patchPalette).includes(palette), palette);
    assert.equal(schemas.UpdateUserPreferences.required, undefined);
    assert.equal(schemas.UpdateUserPreferences.additionalProperties, false);
    assert.deepEqual(Object.keys(schemas.UpdateUserPreferences.properties as Json).sort(), [
        "cardCutOffReminders",
        "cardPaymentReminders",
        "currency",
        "debtReminders",
        "installmentChargeReminders",
        "locale",
        "palette",
        "recurringPaymentReminders",
        "reminderLeadDays",
        "theme",
        "timeZone",
    ]);
    assert.deepEqual((schemas.Currency.required as string[]).sort(), ["code", "minorUnits", "name"]);
    assert.deepEqual((schemas.Locale.required as string[]).sort(), ["code", "name"]);
});

void test("R8, R18: la descripción dice que la moneda es solo de presentación y que locale no traduce, y el 404 es uniforme", () => {
    const patch = JSON.stringify(doc.paths["/usuarios/{id}/preferencias"].patch);
    assert.match(patch, /no convierte montos/);
    assert.match(patch, /Solo de presentación/);
    assert.match(patch, /No traduce contenido ni errores/);
    assert.match(patch, /también al administrador del sistema/);
    const currencySchema = JSON.stringify((doc.components.schemas.UserPreferences.properties as Json).currency);
    assert.match(currencySchema, /no convierte montos/);
    const localeSchema = JSON.stringify((doc.components.schemas.UserPreferences.properties as Json).locale);
    assert.match(localeSchema, /No traduce contenido ni errores/);
    assert.match(JSON.stringify(doc.paths["/monedas"].get), /2 decimales/);
});

void test("R18: ningún esquema financiero declara moneda, locale ni tema", () => {
    const financial = ["Account", "Movement", "InstallmentPurchase", "Expense", "Settlement", "Loan", "Investment"];
    for (const name of financial) {
        const schema = doc.components.schemas[name] as Json | undefined;
        if (schema === undefined) {
            assert.ok(!["Account", "Movement"].includes(name), `falta el esquema ${name}`);
            continue;
        }
        const properties = Object.keys(schema.properties as Json);
        for (const forbidden of ["currency", "locale", "theme"]) {
            assert.ok(!properties.includes(forbidden), `${name}.${forbidden}`);
        }
    }
});

void test("R18: las respuestas reales de las cuatro operaciones y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withPreferencesWorld(async (world, app) => {
            const id = world.ana.user.id;
            await world.mine(world.ana);
            await world.patch(world.ana, id, { currency: "USD", theme: "DARK", locale: "en-US" });
            await world.patch(world.ana, id, {});
            await world.get(world.beto, id);
            await world.get(world.ana, id, "?x=1");
            await app.call("GET", CURRENCIES, world.ana);
            await app.call("GET", LOCALES, world.ana);
            await app.call("GET", CURRENCIES);
            await app.call("PUT", preferencesPath(id), world.ana, {});
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => /preferencias|monedas|locales/.test(response.path));
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["200", "200", "400", "404", "400", "200", "200", "401", "405"],
    );
});
