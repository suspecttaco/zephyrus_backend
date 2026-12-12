import { registerBolaShard } from "./bola-shard.js";
import { openBolaPostgres } from "./bola-postgres-harness.js";
import type { BolaPostgres } from "./bola-postgres-harness.js";

export function registerPostgresBolaShard(file: string): void {
    let opened: BolaPostgres | undefined;
    registerBolaShard(file, {
        name: "sobre Postgres",
        open: async () => (opened = await openBolaPostgres()).harness,
        close: async () => {
            await opened?.close();
        },
    });
}
