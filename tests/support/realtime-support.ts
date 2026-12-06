import { GroupRole } from "../../src/domain/enums.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import type {
    RealtimeConnection,
    RealtimeMessage,
    SendOutcome,
} from "../../src/application/realtime/realtime-types.js";

export class FakeConnection implements RealtimeConnection {
    readonly sent: string[] = [];
    closed: { code: number; reason: string } | undefined;

    constructor(
        readonly userId: string,
        readonly tokenId = `token-${userId}`,
        private readonly outcome: SendOutcome = "sent",
        private readonly failure?: Error,
    ) {}

    send(payload: string): SendOutcome {
        if (this.failure) throw this.failure;
        if (this.outcome === "sent") this.sent.push(payload);
        return this.outcome;
    }

    close(code: number, reason: string): void {
        this.closed = { code, reason };
    }

    messages(): RealtimeMessage[] {
        return this.sent.map((raw) => JSON.parse(raw) as RealtimeMessage);
    }
}

export class FakeMemberships {
    private readonly members = new Map<string, Set<string>>();

    add(groupId: string, userId: string): void {
        const set = this.members.get(groupId) ?? new Set<string>();
        set.add(userId);
        this.members.set(groupId, set);
    }

    remove(groupId: string, userId: string): void {
        this.members.get(groupId)?.delete(userId);
    }

    find(groupId: string, userId: string): Promise<GroupMembership | null> {
        return Promise.resolve(
            this.members.get(groupId)?.has(userId)
                ? new GroupMembership({ groupId, userId, role: GroupRole.MEMBER })
                : null,
        );
    }

    findByGroup(groupId: string): Promise<GroupMembership[]> {
        return Promise.resolve(
            [...(this.members.get(groupId) ?? [])].map(
                (userId) => new GroupMembership({ groupId, userId, role: GroupRole.MEMBER }),
            ),
        );
    }
}

export function sampleMessage(overrides: Partial<RealtimeMessage> = {}): RealtimeMessage {
    return {
        id: "00000000-0000-4000-8000-000000000001",
        type: "balance.changed",
        occurredAt: "2026-12-01T00:00:00.000Z",
        groupId: null,
        data: { cause: "expense.created" },
        ...overrides,
    };
}
