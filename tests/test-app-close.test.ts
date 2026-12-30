import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemoryRepositories, startTestAppWith } from "./helpers.js";

void test("close() espera la proyección que la última respuesta dejó en curso", async () => {
    const repos = createMemoryRepositories();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held = false;
    let reading = false;
    const events = repos.eventRepository;
    const readAfter = events.readAfter.bind(events);
    events.readAfter = async (...args) => {
        if (held) {
            reading = true;
            await gate;
        }
        return readAfter(...args);
    };
    const app = await startTestAppWith(repos);
    let closed = false;
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> => (closing ??= app.close().then(() => void (closed = true)));
    try {
        const send = (path: string, method: string, body: unknown): Promise<Response> =>
            app.api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        const account = await send("/cuentas", "POST", {
            type: "CREDIT",
            name: "Tarjeta",
            creditLimitInCents: 1_000_000,
            cutOffDay: 10,
        });
        assert.equal(account.status, 201);
        const { id } = (await account.json()) as { id: string };
        // La proyección retenida ocupa la unidad de trabajo en memoria: solo la última escritura va tras la puerta.
        held = true;
        const movement = await send(`/cuentas/${id}/movimientos`, "POST", {
            type: "EXPENSE",
            amountInCents: 100,
            description: "cafe",
        });
        assert.equal(movement.status, 201);
        assert.equal(reading, true, "la proyección no llegó a arrancar");

        void close();
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(closed, false);
    } finally {
        release();
        await close();
    }
});
