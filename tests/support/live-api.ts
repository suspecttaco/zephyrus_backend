import { randomUUID } from "node:crypto";

export interface LiveUser {
    id: string;
    token: string;
}

export const PASSWORD = "Clave-Centinela-1234";

export interface LiveReply {
    status: number;
    body: Record<string, unknown>;
    headers: Headers;
    raw: Buffer;
}

export async function liveRequest(
    base: string,
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
): Promise<LiveReply> {
    const response = await fetch(`${base}${path}`, {
        method,
        headers: {
            ...extraHeaders,
            ...(token ? { authorization: `Bearer ${token}` } : {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = Buffer.from(await response.arrayBuffer());
    const isJson = (response.headers.get("content-type") ?? "").includes("json");
    const text = isJson ? raw.toString("utf8") : "";
    return {
        status: response.status,
        body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
        headers: response.headers,
        raw,
    };
}

export async function liveCall(
    base: string,
    method: string,
    path: string,
    token?: string,
    body?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
    const { status, body: parsed } = await liveRequest(base, method, path, token, body);
    return { status, body: parsed };
}

export async function registerLive(base: string, label: string): Promise<LiveUser> {
    const reply = await liveCall(base, "POST", "/api/v1/auth/register", undefined, {
        email: `${label}-${randomUUID().slice(0, 8)}@example.test`,
        password: PASSWORD,
        name: label,
    });
    if (reply.status !== 201) throw new Error(`register failed: ${String(reply.status)}`);
    return { id: (reply.body.user as { id: string }).id, token: String(reply.body.accessToken) };
}

// ana administra el hogar; beto es el deudor. La liquidacion beto -> ana la crea ana (administradora del hogar).
export async function liveHousehold(base: string) {
    const ana = await registerLive(base, "ana");
    const beto = await registerLive(base, "beto");
    const group = await liveCall(base, "POST", "/api/v1/grupohogares", ana.token, { name: "Casa" });
    if (group.status !== 201) throw new Error(`group failed: ${String(group.status)}`);
    const groupId = String(group.body.id);
    const member = await liveCall(base, "POST", `/api/v1/grupohogares/${groupId}/miembros`, ana.token, {
        userId: beto.id,
        role: "MEMBER",
    });
    if (member.status !== 201) throw new Error(`member failed: ${String(member.status)}`);
    const createSettlement = async (amountInCents = 40): Promise<string> => {
        const reply = await liveCall(base, "POST", "/api/v1/liquidaciones", ana.token, {
            groupId,
            fromUserId: beto.id,
            toUserId: ana.id,
            amountInCents,
        });
        if (reply.status !== 201) throw new Error(`settlement failed: ${String(reply.status)}`);
        return String(reply.body.id);
    };
    const inbox = async (who: LiveUser, query = ""): Promise<Record<string, unknown>[]> => {
        const reply = await liveCall(base, "GET", `/api/v1/notificaciones${query}`, who.token);
        if (reply.status !== 200) throw new Error(`inbox failed: ${String(reply.status)}`);
        return reply.body.data as Record<string, unknown>[];
    };
    const waitForInbox = async (
        who: LiveUser,
        count: number,
        timeoutMs = 10_000,
    ): Promise<Record<string, unknown>[]> => {
        const deadline = Date.now() + timeoutMs;
        for (;;) {
            const items = await inbox(who);
            if (items.length >= count) return items;
            if (Date.now() > deadline)
                throw new Error(`inbox of ${who.id} has ${String(items.length)} of ${String(count)}`);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    };
    return { ana, beto, groupId, createSettlement, inbox, waitForInbox };
}

export interface LiveDebt {
    debtorId: string;
    creditorId: string;
    amountInCents: number;
}

export function liveExpenseSplit(base: string, token: string, request: Record<string, unknown>): Promise<LiveReply> {
    return liveRequest(base, "POST", "/api/v1/gastos/repartir", token, request);
}

export async function liveDebts(base: string, token: string, groupId: string): Promise<LiveDebt[]> {
    const reply = await liveCall(base, "GET", `/api/v1/grupos/${groupId}/deudas`, token);
    if (reply.status !== 200) throw new Error(`debts failed: ${String(reply.status)}`);
    return reply.body.data as LiveDebt[];
}
