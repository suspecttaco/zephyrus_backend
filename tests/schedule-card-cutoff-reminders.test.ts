import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_CUTOFF_JOB, cardCutOffJobId } from "../src/application/card-cutoff-job.js";
import { ScheduleCardCutoffReminders } from "../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { AccountType } from "../src/domain/enums.js";
import { RecordingQueue, at, cutoffWorld } from "./support/card-cutoff-support.js";

const settings = (batch = 200) => ({ leadDays: 3, batch, enqueueTimeoutMs: 200 });

async function setup(batch = 200) {
    const world = await cutoffWorld();
    const queue = new RecordingQueue();
    const failures: string[] = [];
    const scheduler = new ScheduleCardCutoffReminders(world.repos.accountRepository, queue, settings(batch), (name) => {
        failures.push(name);
    });
    return { ...world, queue, scheduler, failures };
}

void test("R5: encola la tarjeta en el borde leadDays y no la de leadDays + 1, con jobId determinista", async () => {
    const { card, queue, scheduler } = await setup();
    const inside = await card(18);
    await card(19);
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.deepEqual(report, { found: 1, enqueued: 1, duplicates: 0, failed: 0 });
    assert.deepEqual(queue.recorded, [
        {
            name: CARD_CUTOFF_JOB,
            data: { accountId: inside.id, cutOffDate: "2026-12-18" },
            options: { jobId: cardCutOffJobId(inside.id, "2026-12-18") },
        },
    ]);
    assert.equal(queue.recorded[0].options.jobId, `cutoff-${inside.id}-2026-12-18`);
});

void test("R5: una tarjeta con corte hoy entra en la ventana", async () => {
    const { card, queue, scheduler } = await setup();
    const today = await card(15);
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.equal(report.found, 1);
    assert.equal(queue.recorded[0].data.cutOffDate, "2026-12-15");
    assert.equal(queue.recorded[0].data.accountId, today.id);
});

void test("R5: el dia 31 en un mes corto usa la fecha efectiva", async () => {
    const { card, queue, scheduler } = await setup();
    await card(31);
    assert.equal((await scheduler.execute({ now: at("2026-02-24") })).found, 0);
    assert.equal((await scheduler.execute({ now: at("2026-02-25") })).found, 1);
    assert.equal(queue.recorded[0].data.cutOffDate, "2026-02-28");
});

void test("R5: solo tarjetas CREDIT con corte, de todos los usuarios", async () => {
    const { card, queue, scheduler, OTHER_USER_ID } = await setup();
    await card(16, { type: AccountType.DEBIT });
    await card(null);
    const mine = await card(16);
    const theirs = await card(17, { userId: OTHER_USER_ID });
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.equal(report.found, 2);
    assert.deepEqual(queue.recorded.map((job) => job.data.accountId).sort(), [mine.id, theirs.id].sort());
});

void test("R5: recorre varios lotes por afterId sin saltar ni repetir cuentas", async () => {
    const { card, queue, scheduler } = await setup(2);
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) ids.push((await card(16)).id);
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.deepEqual(report, { found: 5, enqueued: 5, duplicates: 0, failed: 0 });
    assert.deepEqual(
        queue.recorded.map((job) => job.data.accountId),
        [...ids].sort(),
    );
});

void test("R5: dos barridos seguidos no duplican el trabajo", async () => {
    const { card, queue, scheduler } = await setup();
    await card(16);
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 1,
        enqueued: 1,
        duplicates: 0,
        failed: 0,
    });
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 1,
        enqueued: 0,
        duplicates: 1,
        failed: 0,
    });
    assert.equal((await queue.stats()).waiting, 1);
});

void test("R5: con la cola caida no lanza, cuenta failed y el siguiente ciclo reintenta", async () => {
    const { card, queue, scheduler, failures } = await setup();
    await card(16);
    queue.down = true;
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 1,
        enqueued: 0,
        duplicates: 0,
        failed: 1,
    });
    assert.deepEqual(failures, [CARD_CUTOFF_JOB]);
    queue.down = false;
    assert.deepEqual(await scheduler.execute({ now: at("2026-12-15") }), {
        found: 1,
        enqueued: 1,
        duplicates: 0,
        failed: 0,
    });
});

void test("R5: shouldStop corta el barrido a mitad sin encolar el resto", async () => {
    const { card, queue, scheduler } = await setup();
    for (let index = 0; index < 4; index += 1) await card(16);
    let calls = 0;
    const report = await scheduler.execute({
        now: at("2026-12-15"),
        shouldStop: () => {
            calls += 1;
            return calls > 3;
        },
    });
    assert.ok(report.enqueued >= 1 && report.enqueued < 4, JSON.stringify(report));
    assert.equal(queue.recorded.length, report.enqueued);
});

void test("R5: un fallo al leer cuentas sube al llamador (el temporizador lo registra)", async () => {
    const { repos, queue } = await setup();
    const broken = new ScheduleCardCutoffReminders(
        Object.assign(Object.create(repos.accountRepository) as typeof repos.accountRepository, {
            findCreditWithCutOff: () => Promise.reject(new Error("db down")),
        }),
        queue,
        settings(),
    );
    await assert.rejects(broken.execute({ now: at("2026-12-15") }), /db down/);
});
