import { AuditLogSink } from "../../../application/audit-log-sink.js";
import { DomainEventBus } from "../../../application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../../application/domain-event-recorder.js";
import { AssignGroupAdmin } from "../../../application/use-cases/admin/assign-group-admin.js";
import { GrantSystemAdmin } from "../../../application/use-cases/admin/grant-system-admin.js";
import { ListOrphanHouseholds } from "../../../application/use-cases/admin/list-orphan-households.js";
import { BusinessConflictError, DomainValidationError, NotFoundError } from "../../../domain/errors.js";
import { describeFailure } from "../../describe-failure.js";
import { loadPersistenceConfig } from "../../persistence-config.js";
import { createPersistence } from "../../persistence.js";
import type { Persistence } from "../../persistence.js";

export interface AdminCliIo {
    out: (line: string) => void;
    err: (line: string) => void;
}

export interface AdminCliDeps {
    createPersistence: typeof createPersistence;
}

const REAL_DEPS: AdminCliDeps = { createPersistence };
const LABEL = "admin";
const USAGE =
    "usage: admin grant <email> [--confirm] | orphan-households | assign-group-admin <groupId> <userId> [--confirm]";

type Command =
    | { name: "grant"; email: string; confirm: boolean }
    | { name: "orphan-households" }
    | { name: "assign-group-admin"; groupId: string; userId: string; confirm: boolean };

function parse(argv: readonly string[]): Command | null {
    const confirm = argv.includes("--confirm");
    const [name, ...args] = argv.filter((argument) => argument !== "--confirm");
    if (args.some((argument) => argument.startsWith("-"))) return null;
    if (name === "grant" && args.length === 1) return { name, email: args[0], confirm };
    if (name === "orphan-households" && args.length === 0 && !confirm) return { name };
    if (name === "assign-group-admin" && args.length === 2) {
        return { name, groupId: args[0], userId: args[1], confirm };
    }
    return null;
}

// Solo host y nombre: la URL lleva usuario y contraseña.
function target(databaseUrl: string): { host: string; database: string } {
    const url = new URL(databaseUrl);
    return {
        host: url.searchParams.get("host") ?? url.host,
        database: decodeURIComponent(url.pathname.slice(1)),
    };
}

async function run(command: Command, persistence: Persistence): Promise<object> {
    const {
        userRepository: users,
        groupRepository: groups,
        groupMembershipRepository: memberships,
        unitOfWork,
    } = persistence;
    if (command.name === "grant") {
        const domainEvents = new TransactionalDomainEventRecorder({
            events: persistence.eventRepository,
            unitOfWork,
            bus: new DomainEventBus(),
            sinks: [new AuditLogSink(persistence.auditLogRepository)],
        });
        return new GrantSystemAdmin(users, unitOfWork, domainEvents).execute(command);
    }
    if (command.name === "assign-group-admin") {
        return new AssignGroupAdmin(groups, memberships, users, unitOfWork).execute(command);
    }
    return { households: await new ListOrphanHouseholds(groups, memberships, users).execute() };
}

function reason(error: unknown): string {
    // Los mensajes de estos errores son literales del código, sin datos de la conexión.
    if (error instanceof NotFoundError || error instanceof BusinessConflictError) return error.message;
    if (error instanceof DomainValidationError) return "invalid email format";
    return describeFailure(error);
}

export async function runAdminCli(
    argv: readonly string[],
    env: NodeJS.ProcessEnv,
    io: AdminCliIo,
    deps: AdminCliDeps = REAL_DEPS,
): Promise<number> {
    const command = parse(argv);
    if (!command) {
        io.err(USAGE);
        return 2;
    }
    let persistence;
    let database;
    try {
        const config = loadPersistenceConfig(env);
        if (config.driver === "memory") {
            io.err(
                `${LABEL}: PERSISTENCE_DRIVER resolves to memory: there are no stored accounts. Set PERSISTENCE_DRIVER=postgres.`,
            );
            return 1;
        }
        database = target(config.databaseUrl);
        persistence = await deps.createPersistence(config);
    } catch (error) {
        io.err(`${LABEL}: ${describeFailure(error)}`);
        return 1;
    }
    try {
        const result = await run(command, persistence);
        io.out(JSON.stringify({ command: `${LABEL} ${command.name}`, database, ...result }));
        return 0;
    } catch (error) {
        io.err(`${LABEL} ${command.name} (${database.host}/${database.database}): ${reason(error)}`);
        return 1;
    } finally {
        await persistence.close().catch(() => undefined);
    }
}
