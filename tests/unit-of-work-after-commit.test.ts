import { test } from "node:test";
import assert from "node:assert/strict";
import { directUnitOfWork } from "../src/application/unit-of-work.js";
import { MemoryUnitOfWork } from "../src/infrastructure/memory/memory-unit-of-work.js";

function silenceErrors(): { restore: () => void; calls: unknown[][] } {
    const original = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => {
        calls.push(args);
    };
    return { restore: () => (console.error = original), calls };
}

void test("R6: directUnitOfWork ejecuta el hook de inmediato", () => {
    const seen: string[] = [];
    directUnitOfWork.afterCommit?.(() => seen.push("hook"));
    assert.deepEqual(seen, ["hook"]);
});

void test("R6: un hook que lanza no altera el resultado ya confirmado y se registra sin detalles", async () => {
    const capture = silenceErrors();
    try {
        directUnitOfWork.afterCommit?.(() => {
            throw new Error("secreto");
        });
        const uow = new MemoryUnitOfWork([]);
        const result = await uow.run(() => {
            uow.afterCommit((): void => {
                throw new Error("secreto");
            });
            return Promise.resolve("ok");
        });
        assert.equal(result, "ok");
        assert.equal(capture.calls.length, 2);
        assert.doesNotMatch(JSON.stringify(capture.calls), /secreto/);
    } finally {
        capture.restore();
    }
});

void test("R6: un hook que lanza no impide que se ejecuten los siguientes", async () => {
    const capture = silenceErrors();
    try {
        const uow = new MemoryUnitOfWork([]);
        const seen: string[] = [];
        await uow.run(() => {
            uow.afterCommit(() => {
                throw new Error("x");
            });
            uow.afterCommit(() => seen.push("segundo"));
            return Promise.resolve();
        });
        assert.deepEqual(seen, ["segundo"]);
    } finally {
        capture.restore();
    }
});
