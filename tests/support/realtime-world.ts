import { randomUUID } from "node:crypto";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import { Group } from "../../src/domain/entities/group.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../../src/domain/enums.js";
import { startTestAppWith, createMemoryRepositories } from "../helpers.js";
import type { RealtimeTestOptions, TestApp } from "../helpers.js";
import { defaultAuthDependencies } from "./app-auth-defaults.js";
import { makeUser } from "./auth-support.js";
import { connect, flush, realFrames } from "./realtime-client.js";
import type { ConnectOptions, TestSocket } from "./realtime-client.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";

export interface Person {
    id: string;
    token: string;
}

export interface RealtimeWorld {
    app: TestApp & Required<Pick<TestApp, "realtime">>;
    repos: ReturnType<typeof createMemoryRepositories>;
    bus: DomainEventBus;
    recorder: TransactionalDomainEventRecorder;
    groupId: string;
    categoryId: string;
    otherCategoryId: string;
    ana: Person;
    beto: Person;
    carla: Person;
    root: Person;
    sockets: { socket: TestSocket; userId: string }[];
    listen: (person: Person, options?: ConnectOptions) => Promise<TestSocket>;
    call: (person: Person, method: string, path: string, body?: unknown) => Promise<Response>;
    quiet: () => Promise<void>;
    received: (socket: TestSocket) => string[];
    dispose: () => Promise<void>;
}

// Hogar con ana (administradora), beto (miembro), carla (ajena) y un administrador global ajeno al hogar.
export async function realtimeWorld(realtime: RealtimeTestOptions | false = {}): Promise<RealtimeWorld> {
    const repos = createMemoryRepositories();
    const bus = new DomainEventBus();
    const auth = defaultAuthDependencies(repos.userRepository);
    const app = (await startTestAppWith(
        repos,
        { requestLogging: false, eventBus: bus, auth },
        realtime === false ? {} : { realtime },
    )) as TestApp & Required<Pick<TestApp, "realtime">>;
    const person = async (role: UserRole = UserRole.MEMBER): Promise<Person> => {
        const id = randomUUID();
        await repos.userRepository.save(makeUser({ id, role }));
        return { id, token: (await auth.tokenService.sign(id)).accessToken };
    };
    const [ana, beto, carla, root] = [
        await person(),
        await person(),
        await person(),
        await person(UserRole.HOUSEHOLD_ADMIN),
    ];
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: ana.id });
    await repos.groupRepository.save(group);
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId: ana.id, role: GroupRole.GROUP_ADMIN }),
    );
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId: beto.id, role: GroupRole.MEMBER }),
    );
    const [first, second] = (await repos.expenseCategoryRepository.list({ page: 1, limit: 2 })).items;
    const sockets: { socket: TestSocket; userId: string }[] = [];
    const idOf = new Map<TestSocket, string>();
    return {
        app,
        repos,
        bus,
        recorder: new TransactionalDomainEventRecorder({
            events: repos.eventRepository,
            unitOfWork: repos.unitOfWork,
            bus,
        }),
        groupId: group.id,
        categoryId: first.id,
        otherCategoryId: second.id,
        ana,
        beto,
        carla,
        root,
        sockets,
        listen: async (who, options = {}) => {
            const socket = await connect(app.realtime.wsURL, { token: who.token, ...options });
            sockets.push({ socket, userId: who.id });
            idOf.set(socket, who.id);
            return socket;
        },
        call: (who, method, path, body) =>
            fetch(`${app.baseURL}/api/v1${path}`, {
                method,
                headers: {
                    authorization: `Bearer ${who.token}`,
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            }),
        quiet: () =>
            flush(
                app.realtime.hub,
                sockets.filter(({ socket }) => socket.ws.readyState === 1),
            ),
        received: (socket) => realFrames(socket).map((frame) => frame.type),
        dispose: async () => {
            for (const { socket } of sockets) socket.ws.terminate();
            await app.close();
        },
    };
}

export async function withRealtimeWorld(
    run: (world: RealtimeWorld) => Promise<void>,
    realtime: RealtimeTestOptions | false = {},
): Promise<void> {
    const world = await realtimeWorld(realtime);
    try {
        await run(world);
    } finally {
        await world.dispose();
    }
}
