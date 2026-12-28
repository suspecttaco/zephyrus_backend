import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FeedbackThrottle } from "../src/application/feedback-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { SendFeedback } from "../src/application/use-cases/feedback/send-feedback.js";
import type { SendFeedbackInput } from "../src/application/use-cases/feedback/send-feedback.js";
import { UpdateFeedbackStatus } from "../src/application/use-cases/feedback/update-feedback-status.js";
import { ListFeedback } from "../src/application/use-cases/feedback/list-feedback.js";
import { FeedbackStatus, FeedbackType, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError, TooManyAttemptsError, UnauthenticatedError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { makeUser } from "./support/auth-support.js";

const HOUR = 3_600_000;

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    let time = Date.parse("2026-12-28T10:00:00.000Z");
    const now = () => new Date(time);
    const advance = (ms: number) => (time += ms);
    const throttle = new FeedbackThrottle(new MemoryLoginAttemptStore(() => time));
    const send = new SendFeedback({
        feedback: repos.feedbackRepository,
        users: repos.userRepository,
        throttle,
        unitOfWork: repos.unitOfWork,
        now,
    });
    const update = new UpdateFeedbackStatus({
        feedback: repos.feedbackRepository,
        users: repos.userRepository,
        unitOfWork: repos.unitOfWork,
        now,
    });
    const user = async (role = UserRole.MEMBER) => {
        const created = makeUser({ role });
        await repos.userRepository.save(created);
        return { userId: created.id, ownerUserId: created.id, role };
    };
    const total = async () => (await repos.feedbackRepository.search({ page: 1, limit: 100 })).total;
    return { repos, throttle, send, update, user, total, advance };
}

function input(context: SendFeedbackInput["context"], ip = "10.0.0.1"): SendFeedbackInput {
    return { context, ip, type: FeedbackType.IDEA, message: "Una idea para la app" };
}

const waitOf = async (promise: Promise<unknown>): Promise<number> => {
    try {
        await promise;
    } catch (error) {
        assert.ok(error instanceof TooManyAttemptsError);
        return error.retryAfterSeconds;
    }
    return assert.fail("debió frenar");
};

void test("R5: cinco envíos por hora; el sexto espera el resto de la ventana y no gasta la cuota diaria", async () => {
    const { send, user, total, advance } = world();
    const ana = await user();
    for (let index = 0; index < 5; index += 1) await send.execute(input(ana));
    advance(HOUR / 4);
    assert.equal(await waitOf(send.execute(input(ana))), 2700);
    for (let index = 0; index < 30; index += 1) await assert.rejects(send.execute(input(ana, "10.0.0.2")));
    assert.equal(await total(), 5);
    advance(HOUR);
    await send.execute(input(ana));
    assert.equal(await total(), 6);
});

void test("R5: veinte envíos por 24 horas, repartidos en varias horas", async () => {
    const { send, user, total, advance } = world();
    const ana = await user();
    for (let hour = 0; hour < 4; hour += 1) {
        for (let index = 0; index < 5; index += 1) await send.execute(input(ana));
        advance(HOUR + 1000);
    }
    const wait = await waitOf(send.execute(input(ana)));
    assert.equal(wait, (24 * HOUR - 4 * (HOUR + 1000)) / 1000);
    assert.equal(await total(), 20);
    advance(24 * HOUR);
    await send.execute(input(ana));
});

void test("R5: con la hora y el día agotados a la vez, la espera es la del día", async () => {
    const { send, user, total, advance } = world();
    const ana = await user();
    for (let window = 0; window < 4; window += 1) {
        if (window > 0) advance(HOUR + 1000);
        for (let index = 0; index < 5; index += 1) await send.execute(input(ana));
    }
    assert.equal(await waitOf(send.execute(input(ana))), (24 * HOUR - 3 * (HOUR + 1000)) / 1000);
    assert.equal(await total(), 20);
});

void test("R5: treinta por hora por IP, aunque sean usuarios distintos", async () => {
    const { send, user, total } = world();
    for (let person = 0; person < 6; person += 1) {
        const context = await user();
        for (let index = 0; index < 5; index += 1) await send.execute(input(context));
    }
    const other = await user();
    assert.equal(await waitOf(send.execute(input(other))), 3600);
    assert.equal(await total(), 30);
    await send.execute(input(other, "10.0.0.9"));
});

void test("R5: si el almacén de contadores falla, el envío pasa", async () => {
    const broken = () => Promise.reject(new Error("caído"));
    const throttle = new FeedbackThrottle({ read: broken, increment: broken, remove: broken });
    assert.equal(await throttle.consume(randomUUID(), "10.0.0.1"), 0);
});

void test("R1, R12: un autor inexistente o eliminado no puede enviar y no queda nada", async () => {
    const { repos, send, user, total } = world();
    const ghost = { userId: randomUUID(), ownerUserId: randomUUID(), role: UserRole.MEMBER };
    await assert.rejects(send.execute(input(ghost)), UnauthenticatedError);
    const ana = await user();
    const stored = await repos.userRepository.findById(ana.ownerUserId);
    assert.ok(stored);
    await repos.userRepository.save(stored.anonymize(new Date(), "hash-inservible"));
    await assert.rejects(send.execute(input(ana)), UnauthenticatedError);
    assert.equal(await total(), 0);
});

void test("R8, R9, R10: cambia de estado, repetirlo no escribe y solo el administrador gestiona", async () => {
    const { repos, send, update, user, advance } = world();
    const ana = await user();
    const admin = await user(UserRole.SYSTEM_ADMIN);
    const { id } = await send.execute(input(ana));
    let writes = 0;
    const save = repos.feedbackRepository.save.bind(repos.feedbackRepository);
    repos.feedbackRepository.save = (feedback) => {
        writes += 1;
        return save(feedback);
    };
    const mark = (status: FeedbackStatus, context = admin, feedbackId = id) =>
        update.execute({ context, feedbackId, status });

    const unchanged = await mark(FeedbackStatus.NEW);
    assert.deepEqual([unchanged.feedback.statusChangedAt, writes], [null, 0]);
    const read = await mark(FeedbackStatus.READ);
    advance(HOUR);
    const repeated = await mark(FeedbackStatus.READ);
    assert.deepEqual([repeated.feedback.statusChangedAt, writes], [read.feedback.statusChangedAt, 1]);
    assert.equal(repeated.author.name.length > 0, true);

    await assert.rejects(mark(FeedbackStatus.READ, admin, randomUUID()), NotFoundError);
    await assert.rejects(mark(FeedbackStatus.READ, admin, "no-es-uuid"), NotFoundError);
    await assert.rejects(mark(FeedbackStatus.NEW, ana), ForbiddenError);
    const list = new ListFeedback(repos.feedbackRepository, repos.userRepository);
    await assert.rejects(list.execute({ context: ana, query: { page: 1, limit: 10 } }), ForbiddenError);
});
