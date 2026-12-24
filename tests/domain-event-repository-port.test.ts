import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryEventRepository } from "../src/infrastructure/memory/in-memory-event-repository.js";
import { PostgresEventRepository } from "../src/infrastructure/postgres/postgres-event-repository.js";

const root = join(import.meta.dirname, "..");
const FORBIDDEN = /^(update|delete|remove|save|upsert|truncate|clear|purge)/i;

function methodsOf(prototype: object): string[] {
    return Object.getOwnPropertyNames(prototype).filter((name) => name !== "constructor");
}

void test("R4: el puerto declara solo append, search, readAfter y eraseActor (N87)", () => {
    const source = readFileSync(join(root, "src/domain/repositories/event-repository.ts"), "utf8");
    const body = /export interface IEventRepository \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const members = [...body.matchAll(/^\s{4}(\w+)\(/gm)].map((match) => match[1]);
    assert.deepEqual(members, ["append", "search", "readAfter", "eraseActor"]);
});

void test("R4: los adaptadores memory y Postgres no exponen update, delete ni save", () => {
    for (const prototype of [InMemoryEventRepository.prototype, PostgresEventRepository.prototype]) {
        const methods = methodsOf(prototype);
        assert.deepEqual(
            methods.filter((name) => FORBIDDEN.test(name)),
            [],
            methods.join(","),
        );
        for (const required of ["append", "search", "readAfter"]) assert.ok(methods.includes(required), required);
    }
});

void test("R22: search exige visibilidad en su tipo (campo obligatorio)", () => {
    const source = readFileSync(join(root, "src/domain/repositories/event-repository.ts"), "utf8");
    assert.match(source, /\n\s+visibility: EventVisibility;/);
    assert.doesNotMatch(source, /visibility\?:/);
});
