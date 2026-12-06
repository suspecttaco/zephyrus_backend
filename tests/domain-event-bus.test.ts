import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { makeEvent } from "./support/domain-events.js";

function capture() {
    const original = console.error;
    const calls: unknown[][] = [];
    console.error = (...args: unknown[]) => void calls.push(args);
    return { calls, restore: () => (console.error = original) };
}

const stored = (sequence = 1) => ({ sequence, event: makeEvent({ payload: { secreto: "tarjeta-4111" } }) });

void test("R6: entrega a los manejadores en orden de registro", () => {
    const bus = new DomainEventBus();
    const seen: string[] = [];
    bus.subscribe({ handle: () => void seen.push("a") });
    bus.subscribe({ handle: () => void seen.push("b") });
    bus.subscribe({ handle: () => void seen.push("c") });
    bus.dispatch(stored());
    assert.deepEqual(seen, ["a", "b", "c"]);
});

void test("R6: un manejador que lanza no impide a los demas ni lanza hacia fuera, y el log no lleva payload", () => {
    const bus = new DomainEventBus();
    const seen: string[] = [];
    bus.subscribe({ handle: () => void seen.push("antes") });
    bus.subscribe({
        handle: () => {
            throw new Error("tarjeta-4111");
        },
    });
    bus.subscribe({ handle: () => void seen.push("despues") });
    const log = capture();
    try {
        assert.doesNotThrow(() => {
            bus.dispatch(stored());
        });
    } finally {
        log.restore();
    }
    assert.deepEqual(seen, ["antes", "despues"]);
    assert.equal(log.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(log.calls), /tarjeta|secreto|4111/);
    assert.match(JSON.stringify(log.calls), /expense\.created/);
});

void test("R6: un manejador asincrono que rechaza se captura sin promesa sin manejar", async () => {
    const bus = new DomainEventBus();
    const seen: string[] = [];
    bus.subscribe({ handle: () => Promise.reject(new Error("tarjeta-4111")) });
    bus.subscribe({ handle: () => void seen.push("siguiente") });
    const log = capture();
    try {
        bus.dispatch(stored());
        await new Promise((resolve) => setImmediate(resolve));
    } finally {
        log.restore();
    }
    assert.deepEqual(seen, ["siguiente"]);
    assert.equal(log.calls.length, 1);
    assert.doesNotMatch(JSON.stringify(log.calls), /tarjeta|4111/);
});

void test("R6: dispatch no espera a un manejador lento", () => {
    const bus = new DomainEventBus();
    let finished = false;
    bus.subscribe({
        handle: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            finished = true;
        },
    });
    bus.dispatch(stored());
    assert.equal(finished, false);
});

void test("R6: subscribe devuelve una baja y un manejador que se da de baja durante la entrega no rompe la iteracion", () => {
    const bus = new DomainEventBus();
    const seen: string[] = [];
    const off = bus.subscribe({ handle: () => void seen.push("a") });
    bus.subscribe({ handle: () => void seen.push("b") });
    bus.dispatch(stored());
    off();
    bus.dispatch(stored());
    assert.deepEqual(seen, ["a", "b", "b"]);
    let unsubscribe: () => void = () => undefined;
    unsubscribe = bus.subscribe({
        handle: () => {
            unsubscribe();
            seen.push("c");
        },
    });
    bus.subscribe({ handle: () => void seen.push("d") });
    bus.dispatch(stored());
    assert.deepEqual(seen.slice(3), ["b", "c", "d"]);
});
