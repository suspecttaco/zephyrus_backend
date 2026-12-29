import { runSweepCli, type CliIo, type ReconcileCliDeps } from "./reconcile-cli.js";
import { createPersistence } from "../../persistence.js";
import { createQueueRuntime } from "../../queue/create-queue-runtime.js";

const REAL_DEPS: ReconcileCliDeps = { createPersistence, createQueueRuntime, now: () => new Date() };

// Una sola pasada del barrido de recordatorios de pago; mismas reglas de salida que notifications:reconcile.
export function runRemindersCli(
    env: NodeJS.ProcessEnv,
    io: CliIo,
    deps: ReconcileCliDeps = REAL_DEPS,
): Promise<number> {
    return runSweepCli(env, io, deps, {
        label: "notifications:reminders",
        execute: ({ paymentReminders }, now) => paymentReminders.execute({ now }),
    });
}
