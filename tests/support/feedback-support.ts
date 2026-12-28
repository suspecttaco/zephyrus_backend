import { randomUUID } from "node:crypto";
import { Feedback } from "../../src/domain/entities/feedback.js";
import type { NewFeedback } from "../../src/domain/entities/feedback.js";
import { FeedbackType, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const FEEDBACK = "/api/v1/comentarios";

export function newFeedback(overrides: Partial<NewFeedback> = {}): Feedback {
    return Feedback.create({
        id: randomUUID(),
        userId: randomUUID(),
        type: FeedbackType.BUG,
        message: "Al guardar el gasto no pasa nada",
        now: new Date("2026-12-28T18:00:00.000Z"),
        ...overrides,
    });
}

export async function feedbackHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const admin = await app.actor(UserRole.SYSTEM_ADMIN);

    const send = (who: Actor | undefined, body: unknown, headers?: Record<string, string>): Promise<Reply> =>
        app.call("POST", FEEDBACK, who, body, headers);
    const list = (who: Actor | undefined, query = "") =>
        app.call("GET", `${FEEDBACK}${query === "" ? "" : `?${query}`}`, who);
    const mark = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("PATCH", `${FEEDBACK}/${id}`, who, body);

    return { app, ana, admin, send, list, mark };
}

export type FeedbackWorld = Awaited<ReturnType<typeof feedbackHttpWorld>>;

export async function withFeedbackWorld(
    run: (world: FeedbackWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const app = await startEntitiesApp(overrides);
    try {
        await run(await feedbackHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
