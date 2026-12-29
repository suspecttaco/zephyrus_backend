import { test } from "node:test";
import assert from "node:assert/strict";
import { CARD_CUTOFF_JOB, cardCutOffJobId } from "../src/application/card-cutoff-job.js";
import { ScheduleCardCutoffReminders } from "../src/application/use-cases/notifications/schedule-card-cutoff-reminders.js";
import { PreferencesTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { AccountType } from "../src/domain/enums.js";
import { RecordingQueue, at, cutoffWorld } from "./support/card-cutoff-support.js";

const settings = (batch = 200) => ({ batch, enqueueTimeoutMs: 200 });

async function setup(batch = 200) {
    const world = await cutoffWorld();
    const queue = new RecordingQueue();
    const failures: string[] = [];
    const scheduler = new ScheduleCardCutoffReminders(
        world.repos.accountRepository,
        queue,
        settings(batch),
        world.repos.userPreferencesRepository,
        (name) => {
            failures.push(name);
        },
    );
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
            options: { jobId: cardCutOffJobId(inside.id, "2026-12-18"), releaseOnComplete: true },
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
        repos.userPreferencesRepository,
    );
    await assert.rejects(broken.execute({ now: at("2026-12-15") }), /db down/);
});

async function zonedSetup(batch = 200) {
    const world = await setup(batch);
    const lookups: string[][] = [];
    const resolver = new PreferencesTimeZoneResolver({
        findByUser: (id) => world.repos.userPreferencesRepository.findByUser(id),
        findTimeZones: (ids) => {
            lookups.push([...ids]);
            return world.repos.userPreferencesRepository.findTimeZones(ids);
        },
    });
    const scheduler = new ScheduleCardCutoffReminders(
        world.repos.accountRepository,
        world.queue,
        settings(batch),
        world.repos.userPreferencesRepository,
        undefined,
        resolver,
    );
    await world.repos.userPreferencesRepository.save(
        UserPreferences.empty(world.DEMO_USER_ID).apply(
            { timeZone: "America/Mazatlan" },
            new Date("2026-12-01T00:00:00Z"),
        ).preferences,
    );
    return { ...world, scheduler, lookups };
}

void test("N81 R11: la ventana se mide con el dia civil del dueno de cada tarjeta (23:59 y 00:00 de UTC-7 y UTC-6)", async () => {
    const { card, queue, scheduler, OTHER_USER_ID, DEMO_USER_ID } = await zonedSetup();
    const mazatlan = await card(16, { userId: DEMO_USER_ID });
    const mexico = await card(16, { userId: OTHER_USER_ID });
    const run = async (iso: string) => {
        queue.recorded.length = 0;
        await scheduler.execute({ now: new Date(iso) });
        return queue.recorded.map((job) => job.data.accountId);
    };
    assert.deepEqual(await run("2026-12-13T05:59:00Z"), []);
    assert.deepEqual(await run("2026-12-13T06:00:00Z"), [mexico.id]);
    assert.deepEqual(await run("2026-12-13T06:59:00Z"), [mexico.id]);
    assert.deepEqual((await run("2026-12-13T07:00:00Z")).sort(), [mazatlan.id, mexico.id].sort());
});

void test("N81 R11: a las 23:30 del dia de corte en UTC-7 la tarjeta aun corta hoy y la de UTC-6 ya espera al mes siguiente", async () => {
    const { card, queue, scheduler, DEMO_USER_ID, OTHER_USER_ID } = await zonedSetup();
    const mazatlan = await card(15, { userId: DEMO_USER_ID });
    await card(15, { userId: OTHER_USER_ID });
    await scheduler.execute({ now: new Date("2026-12-16T06:30:00Z") });
    assert.deepEqual(
        queue.recorded.map((job) => [job.data.accountId, job.data.cutOffDate, job.options?.jobId]),
        [[mazatlan.id, "2026-12-15", cardCutOffJobId(mazatlan.id, "2026-12-15")]],
    );
});

void test("N81 R11, R17: una lectura de zonas por tanda y ninguna por cuenta", async () => {
    const { card, scheduler, lookups, DEMO_USER_ID, OTHER_USER_ID } = await zonedSetup(2);
    for (let index = 0; index < 5; index += 1) {
        await card(15, { userId: index % 2 === 0 ? DEMO_USER_ID : OTHER_USER_ID });
    }
    await scheduler.execute({ now: new Date("2026-12-14T18:00:00Z") });
    assert.equal(lookups.length, 3);
    for (const ids of lookups) assert.ok(ids.length <= 2);
});

void test("N65 R2, R3: la ventana y el interruptor salen de las preferencias de cada dueño", async () => {
    const { repos, card, scheduler, queue, DEMO_USER_ID, OTHER_USER_ID } = await setup();
    const far = await card(30);
    await card(16, { userId: OTHER_USER_ID });
    const save = (userId: string, patch: Parameters<UserPreferences["apply"]>[0]) =>
        repos.userPreferencesRepository.save(UserPreferences.empty(userId).apply(patch, at("2026-12-01")).preferences);
    await save(DEMO_USER_ID, { reminderLeadDays: 15 });
    await save(OTHER_USER_ID, { cardCutOffReminders: false });
    const report = await scheduler.execute({ now: at("2026-12-15") });
    assert.equal(report.found, 1);
    assert.deepEqual(queue.recorded[0].data, { accountId: far.id, cutOffDate: "2026-12-30" });
});
