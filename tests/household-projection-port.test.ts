import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryHouseholdProjectionRepository } from "../src/infrastructure/memory/in-memory-household-projection-repository.js";
import { PostgresHouseholdProjectionRepository } from "../src/infrastructure/postgres/postgres-household-projection-repository.js";

const root = join(import.meta.dirname, "..");
const source = readFileSync(join(root, "src/domain/repositories/household-projection-repository.ts"), "utf8");

function methodsOf(prototype: object): string[] {
    return Object.getOwnPropertyNames(prototype)
        .filter((name) => name !== "constructor")
        .sort();
}

const PORT_METHODS = [
    "advanceCheckpoint",
    "checkpoint",
    "lockCheckpoint",
    "reset",
    "summarize",
    "upsertExpense",
    "upsertSettlement",
];

void test("R1: el puerto declara exactamente checkpoint, lockCheckpoint, advanceCheckpoint, upserts, summarize y reset", () => {
    const body = /export interface IHouseholdProjectionRepository \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const members = [...body.matchAll(/^\s{4}(\w+)\(/gm)].map((match) => match[1]);
    assert.deepEqual([...members].sort(), PORT_METHODS);
});

void test("R1: los dos adaptadores implementan el puerto sin metodos publicos de mas", () => {
    for (const prototype of [
        InMemoryHouseholdProjectionRepository.prototype,
        PostgresHouseholdProjectionRepository.prototype,
    ]) {
        const methods = methodsOf(prototype).filter(
            (name) => !["snapshot", "rollback", "commit", "guard"].includes(name),
        );
        assert.deepEqual(methods, PORT_METHODS);
    }
});

void test("R1: los tipos proyectados no llevan descripciones, notas ni texto libre", () => {
    for (const interfaceName of ["ProjectedExpense", "ProjectedSettlement", "HouseholdSummary"]) {
        const body = new RegExp(`export interface ${interfaceName} \\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1] ?? "";
        assert.notEqual(body, "", interfaceName);
        assert.doesNotMatch(body, /description|notes|name|text|email/i, interfaceName);
    }
    const expenseBody = /export interface ProjectedExpense \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    assert.deepEqual(
        [...expenseBody.matchAll(/^\s{4}(\w+):/gm)].map((match) => match[1]),
        ["id", "groupId", "categoryId", "paidBy", "amountInCents", "date", "deleted"],
    );
    const settlementBody = /export interface ProjectedSettlement \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    assert.deepEqual(
        [...settlementBody.matchAll(/^\s{4}(\w+):/gm)].map((match) => match[1]),
        ["id", "groupId", "fromUserId", "toUserId", "amountInCents", "status", "deleted"],
    );
});

void test("R1: el puerto no expone escritura sobre el modelo de escritura", () => {
    assert.doesNotMatch(source, /IExpenseRepository|ISettlementRepository|import .*expense-repository/);
});
