import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNT_EMAIL_JOB, QueueAccountEmailDispatcher } from "../src/application/account-email.js";
import { MailRejectedError, MailUnavailableError } from "../src/application/mailer.js";
import type { Mailer } from "../src/application/mailer.js";
import { createAccountEmailHandler } from "../src/application/use-cases/account-recovery/send-account-email.js";
import { InMemoryJobQueue, InMemoryJobWorker } from "../src/infrastructure/queue/memory-job-queue.js";
import { captureConsole } from "./support/auth-support.js";
import { startAccountRig } from "./support/account-rig.js";

async function userOf(rig: Awaited<ReturnType<typeof startAccountRig>>): Promise<string> {
    const user = await rig.addUser();
    return user.id;
}

void test("R9: el trabajo no lleva token ni correo y la base guarda solo el hash", async () => {
    const rig = await startAccountRig();
    try {
        const userId = await userOf(rig);
        const queued: unknown[] = [];
        const original = rig.queue.enqueue.bind(rig.queue);
        rig.queue.enqueue = (name, data, options) => {
            queued.push(data);
            return original(name, data, options);
        };
        await rig.dispatcher.dispatch({ kind: "reset_password", userId });
        await rig.flush();
        assert.deepEqual(queued, [{ kind: "reset_password", userId }]);
        const token = rig.lastToken();
        assert.equal(await rig.repos.accountTokenRepository.findByHash(token), null);
        assert.ok(await rig.storedToken(token));
        assert.match(rig.mailer.sent[0].text, /\/restablecer-contrasena#token=/);
    } finally {
        await rig.close();
    }
});

void test("R18: superado el tope diario el correo se descarta con un log de error", async () => {
    const rig = await startAccountRig({ dailyCap: 1 });
    const logs = captureConsole();
    try {
        const userId = await userOf(rig);
        await rig.dispatcher.dispatch({ kind: "password_changed", userId });
        await rig.dispatcher.dispatch({ kind: "password_changed", userId });
        await rig.flush();
        assert.equal(rig.mailer.sent.length, 1);
        assert.match(logs.output(), /"level":"error".*mail_daily_cap_reached/);
    } finally {
        logs.restore();
        await rig.close();
    }
});

void test("R21: con none o con un usuario inexistente no se crea token ni correo", async () => {
    const none: Mailer = { driver: "none", send: () => Promise.reject(new Error("no debe llamarse")) };
    const rig = await startAccountRig({ mailer: none });
    try {
        const userId = await userOf(rig);
        await rig.dispatcher.dispatch({ kind: "verify_email", userId });
        await rig.dispatcher.dispatch({ kind: "reset_password", userId: randomUUID() });
        await rig.flush();
        assert.equal(await rig.repos.accountTokenRepository.deleteExpired(new Date(8.64e14), 10), 0);
        assert.equal((await rig.queue.stats()).deadLettered, 0);
    } finally {
        await rig.close();
    }
});

async function deadLettersAfter(error: Error): Promise<{ attempts: number; deadLettered: number; output: string }> {
    let attempts = 0;
    const logs = captureConsole();
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 3, baseMs: 1, maxMs: 2 }, maxPayloadBytes: 4096 });
    const worker = new InMemoryJobWorker(queue, { concurrency: 1, shutdownTimeoutMs: 100 });
    const rig = await startAccountRig();
    try {
        const user = await rig.addUser();
        const failing: Mailer = {
            driver: "memory",
            send: () => {
                attempts += 1;
                return Promise.reject(error);
            },
        };
        worker.register(ACCOUNT_EMAIL_JOB, createAccountEmailHandler({ ...rig.handler, mailer: failing }));
        await worker.start();
        await new QueueAccountEmailDispatcher(queue, 500).dispatch({ kind: "password_changed", userId: user.id });
        for (let round = 0; round < 400 && (await queue.stats()).deadLettered === 0; round += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return { attempts, deadLettered: (await queue.stats()).deadLettered, output: logs.output() };
    } finally {
        logs.restore();
        await worker.stop();
        await queue.close();
        await rig.close();
    }
}

void test("R24: un fallo temporal se reintenta y acaba en la DLQ con log de error", async () => {
    const outcome = await deadLettersAfter(new MailUnavailableError("503"));
    assert.equal(outcome.attempts, 3);
    assert.equal(outcome.deadLettered, 1);
    assert.match(outcome.output, /"level":"error".*mail_send_failed/);
});

void test("R25: un rechazo definitivo no se reintenta", async () => {
    const outcome = await deadLettersAfter(new MailRejectedError("invalid_grant"));
    assert.equal(outcome.attempts, 1);
    assert.equal(outcome.deadLettered, 1);
});

void test("R2: el despachador no lanza si la cola falla", async () => {
    const queue = new InMemoryJobQueue({ policy: { maxAttempts: 1, baseMs: 1, maxMs: 2 }, maxPayloadBytes: 1 });
    await new QueueAccountEmailDispatcher(queue, 100).dispatch({ kind: "verify_email", userId: randomUUID() });
    assert.equal((await queue.stats()).waiting, 0);
});
