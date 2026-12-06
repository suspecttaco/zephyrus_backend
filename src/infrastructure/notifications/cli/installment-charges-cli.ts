import { runSweepCli, type CliIo, type ReconcileCliDeps } from "./reconcile-cli.js";
import { createPersistence } from "../../persistence.js";
import { createQueueRuntime } from "../../queue/create-queue-runtime.js";

const REAL_DEPS: ReconcileCliDeps = { createPersistence, createQueueRuntime, now: () => new Date() };

// Una sola pasada del barrido de cargos de mensualidades; mismas reglas de salida que notifications:cutoffs.
export function runInstallmentChargesCli(
    env: NodeJS.ProcessEnv,
    io: CliIo,
    deps: ReconcileCliDeps = REAL_DEPS,
): Promise<number> {
    return runSweepCli(env, io, deps, {
        label: "installments:charge",
        execute: ({ installmentCharges }, now) => installmentCharges.execute({ now }),
    });
}
