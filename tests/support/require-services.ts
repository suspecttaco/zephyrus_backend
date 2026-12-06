import { connect } from "node:net";
import { basename } from "node:path";

const PREFLIGHT_TIMEOUT_MS = 5000;
const DEFAULT_DATABASE_URL = "postgres://postgres:postgrespassword@localhost:5432/backend_db_test";
const DEFAULT_REDIS_URL = "redis://localhost:6379";

export interface ServiceTarget {
    name: "postgres" | "redis";
    host: string;
    port: number;
}

export type ServiceLayer = "integration" | "e2e" | "other";

export function layerOfFile(file: string): ServiceLayer {
    const name = basename(file);
    if (name.endsWith(".itest.ts")) return "integration";
    if (name.endsWith(".e2e.ts")) return "e2e";
    return "other";
}

function target(name: ServiceTarget["name"], url: string, fallbackPort: number): ServiceTarget {
    const parsed = new URL(url);
    return { name, host: parsed.hostname, port: Number(parsed.port || fallbackPort) };
}

// Una prueba de integración con Redis ausente se omite sola; con REQUIRE_SERVICES=1 esa omisión es un fallo.
export function requiredServices(layer: ServiceLayer, env: NodeJS.ProcessEnv = process.env): ServiceTarget[] {
    if (layer === "other") return [];
    const postgres = target("postgres", env.TEST_DATABASE_URL ?? DEFAULT_DATABASE_URL, 5432);
    const redis = target("redis", env.TEST_REDIS_URL ?? DEFAULT_REDIS_URL, 6379);
    if (layer === "e2e" || env.REQUIRE_SERVICES === "1") return [postgres, redis];
    return [postgres];
}

export function isReachable(service: ServiceTarget): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = connect({ host: service.host, port: service.port });
        const finish = (reachable: boolean): void => {
            socket.destroy();
            resolve(reachable);
        };
        socket.setTimeout(PREFLIGHT_TIMEOUT_MS, () => {
            finish(false);
        });
        socket.once("connect", () => {
            finish(true);
        });
        socket.once("error", () => {
            finish(false);
        });
    });
}

export async function missingServices(
    layer: ServiceLayer,
    env: NodeJS.ProcessEnv = process.env,
): Promise<ServiceTarget[]> {
    const required = requiredServices(layer, env);
    const reachable = await Promise.all(required.map((service) => isReachable(service)));
    return required.filter((_, index) => !reachable[index]);
}

export async function preflight(file: string, env: NodeJS.ProcessEnv = process.env): Promise<"ok" | "skip" | "fail"> {
    const missing = await missingServices(layerOfFile(file), env);
    if (missing.length === 0) return "ok";
    const list = missing.map((service) => `${service.name} (${service.host}:${String(service.port)})`).join(", ");
    if (env.REQUIRE_SERVICES === "1") {
        console.error(`REQUIRE_SERVICES=1: ${list} unreachable; ${basename(file)} cannot be skipped`);
        return "fail";
    }
    console.warn(`SKIPPED ${basename(file)}: ${list} unreachable (set REQUIRE_SERVICES=1 to make this a failure)`);
    return "skip";
}

// Se carga con --import: corre antes de cada archivo de prueba de integración o e2e.
const entry = process.argv[1] as string | undefined;
if (entry && layerOfFile(entry) !== "other") {
    const outcome = await preflight(entry);
    if (outcome === "fail") process.exit(1);
    if (outcome === "skip") process.exit(0);
}
