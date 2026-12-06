import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryAuditLogRepository } from "../src/infrastructure/memory/in-memory-audit-log-repository.js";
import { PostgresAuditLogRepository } from "../src/infrastructure/postgres/postgres-audit-log-repository.js";
import { PostgresSecurityAuditRepository } from "../src/infrastructure/postgres/postgres-security-audit-repository.js";

const root = join(import.meta.dirname, "..");
const FORBIDDEN = /^(update|delete|remove|save|upsert|truncate|clear|purge)/i;

const methodsOf = (prototype: object): string[] =>
    Object.getOwnPropertyNames(prototype).filter((name) => name !== "constructor");

void test("R11: el puerto de seguridad declara exclusivamente append", () => {
    const source = readFileSync(join(root, "src/domain/repositories/security-audit-repository.ts"), "utf8");
    const body = /export interface ISecurityAuditRepository \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    assert.deepEqual(
        [...body.matchAll(/^\s{4}(\w+)\(/gm)].map((match) => match[1]),
        ["append"],
    );
});

void test("R11/R13: puerto, memory y Postgres no exponen update, delete, save ni remove", () => {
    for (const prototype of [
        InMemoryAuditLogRepository.prototype,
        PostgresAuditLogRepository.prototype,
        PostgresSecurityAuditRepository.prototype,
    ]) {
        assert.deepEqual(
            methodsOf(prototype).filter((name) => FORBIDDEN.test(name)),
            [],
        );
    }
    assert.deepEqual(methodsOf(PostgresSecurityAuditRepository.prototype), ["append"]);
});

void test("R11: IAuditLogRepository.append conserva la firma de dominio y search devuelve la union", () => {
    const source = readFileSync(join(root, "src/domain/repositories/audit-log-repository.ts"), "utf8");
    assert.match(source, /append\(entry: AuditEntry\): Promise<StoredAuditEntry>/);
    assert.match(source, /search\(query: AuditSearchQuery\): Promise<Page<StoredAuditRecord>>/);
    assert.match(source, /kind: "domain"/);
    assert.match(source, /kind: "security"/);
    for (const field of ["outcome", "action", "entity"])
        assert.match(source, new RegExp(`\\n\\s+${field}\\?: `), field);
});

void test("R7: el adaptador Postgres de seguridad no usa TransactionContext", () => {
    const source = readFileSync(join(root, "src/infrastructure/postgres/postgres-security-audit-repository.ts"), "utf8")
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//"))
        .join("\n");
    assert.doesNotMatch(source, /TransactionContext|PostgresRepository/);
    assert.match(source, /dataSource\.manager/);
});
