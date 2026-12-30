import type { JsonValue } from "../../domain/json-state.js";

export type RealtimeMessageType =
    | "expense.created"
    | "balance.changed"
    | "budget.exceeded"
    | "installment.created"
    | "installment.paid"
    | "installment.advanced"
    | "installment.cancelled"
    | "installment.charged"
    | "installment.rescheduled"
    | "installment.updated";

export interface RealtimeMessage {
    id: string;
    type: RealtimeMessageType;
    occurredAt: string;
    groupId: string | null;
    data: Record<string, JsonValue>;
}

export type Audience = { kind: "group"; groupId: string } | { kind: "user"; userId: string };

export type SendOutcome = "sent" | "skipped" | "closed";

export interface RealtimeConnection {
    readonly userId: string;
    readonly tokenId: string;
    send(payload: string): SendOutcome;
    close(code: number, reason: string): void;
}
