import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

type Json = Record<string, unknown>;

const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, { get?: Json }>;
    components: { schemas: Record<string, Json> };
};

function props(name: string): Record<string, Json> {
    return doc.components.schemas[name].properties as Record<string, Json>;
}

function required(name: string): string[] {
    return doc.components.schemas[name].required as string[];
}

void test("R13: AccountSummary documenta owedToMeInCents y ownShareInCents (anulable) como required", () => {
    for (const key of ["owedToMeInCents", "ownShareInCents"]) assert.ok(required("AccountSummary").includes(key), key);
    assert.equal(props("AccountSummary").ownShareInCents.nullable, true);
    assert.equal(props("AccountSummary").owedToMeInCents.nullable, undefined);
    const description = String(props("AccountSummary").owedToMeInCents.description);
    for (const fragment of ["ACTIVE", "informativo", "hogar", "instantánea"])
        assert.ok(description.includes(fragment), fragment);
    assert.match(String(props("AccountSummary").ownShareInCents.description), /null en DEBIT y CASH/);
    assert.match(String(doc.paths["/cuentas/{id}/resumen"].get?.description), /owedToMeInCents/);
});

void test("R13: CycleTotals y ProjectedItem traen los campos nuevos con el rotulo de ciclos cerrados", () => {
    for (const key of ["owedFromChargesInCents", "owedFromProjectedInCents", "owedToMeInCents", "ownShareInCents"]) {
        assert.ok(required("CycleTotals").includes(key), key);
    }
    assert.equal(props("CycleTotals").ownShareInCents.nullable, true);
    assert.match(String(props("CycleTotals").owedToMeInCents.description), /Aun te deben de este ciclo/);
    assert.match(String(props("CycleTotals").ownShareInCents.description), /null en un ciclo CLOSED/);
    assert.ok(required("ProjectedItem").includes("owedToMeInCents"));
    assert.match(String(doc.paths["/cuentas/{id}/ciclos"].get?.description), /ownShareInCents/);
});

void test("R13: DashboardCard y los items de accounts traen las dos cifras; el agregado no gana campos", () => {
    for (const key of ["owedToMeInCents", "ownShareInCents"]) assert.ok(required("DashboardCard").includes(key), key);
    assert.equal(props("DashboardCard").ownShareInCents.nullable, undefined);
    const items = (props("DashboardAccounts").items as { items: Json }).items;
    for (const key of ["owedToMeInCents", "ownShareInCents"])
        assert.ok((items.required as string[]).includes(key), key);
    assert.equal((items.properties as Record<string, Json>).ownShareInCents.nullable, true);
    assert.deepEqual(required("DashboardAccounts").sort(), [
        "assetsInCents",
        "availableCreditInCents",
        "byType",
        "creditBalanceInFavorInCents",
        "creditLimitInCents",
        "creditUsedInCents",
        "creditUtilizationPercent",
        "installmentDebtInCents",
        "items",
        "netWorthInCents",
    ]);
    assert.match(String(doc.paths["/tablero"].get?.description), /owedToMeInCents/);
});
