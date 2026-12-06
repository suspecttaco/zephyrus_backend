import { request } from "node:http";
import { WebSocket } from "ws";
import type { RealtimeHub } from "../../src/application/realtime/realtime-hub.js";

const WAIT_MS = 3000;

export interface Frame {
    id?: string;
    type: string;
    occurredAt?: string;
    groupId?: string | null;
    data: Record<string, unknown>;
}

export interface ConnectOptions {
    token?: string;
    via?: "subprotocol" | "header";
    headers?: Record<string, string>;
    protocols?: string[];
    autoPong?: boolean;
}

export class TestSocket {
    readonly frames: Frame[] = [];
    readonly raw: string[] = [];
    pings = 0;
    closeInfo: { code: number; reason: string } | undefined;
    readonly closed: Promise<{ code: number; reason: string }>;
    private waiters: (() => void)[] = [];

    constructor(readonly ws: WebSocket) {
        this.closed = new Promise((resolve) => {
            ws.once("close", (code, reason) => {
                this.closeInfo = { code, reason: reason.toString() };
                this.notify();
                resolve(this.closeInfo);
            });
        });
        ws.on("message", (data, isBinary) => {
            if (isBinary) return;
            const text = (data as Buffer).toString();
            this.raw.push(text);
            this.frames.push(JSON.parse(text) as Frame);
            this.notify();
        });
        ws.on("ping", () => {
            this.pings += 1;
            this.notify();
        });
        ws.on("error", () => undefined);
    }

    private notify(): void {
        const current = this.waiters;
        this.waiters = [];
        for (const wake of current) wake();
    }

    // Espera por evento (no por tiempo fijo): se despierta con cada frame y falla solo al agotar el margen.
    async waitFor(predicate: (frames: Frame[]) => boolean, label: string): Promise<void> {
        const deadline = Date.now() + WAIT_MS;
        while (!predicate(this.frames)) {
            if (Date.now() > deadline)
                throw new Error(`timeout waiting for ${label}; got ${JSON.stringify(this.frames)}`);
            await new Promise<void>((resolve) => {
                this.waiters.push(resolve);
                setTimeout(resolve, 50).unref();
            });
        }
    }

    async waitForType(type: string, count = 1): Promise<Frame[]> {
        await this.waitFor((frames) => frames.filter((frame) => frame.type === type).length >= count, type);
        return this.frames.filter((frame) => frame.type === type);
    }

    async waitClosed(): Promise<{ code: number; reason: string }> {
        return await Promise.race([
            this.closed,
            new Promise<never>((_, reject) => {
                setTimeout(() => {
                    reject(new Error("timeout waiting for close"));
                }, WAIT_MS).unref();
            }),
        ]);
    }

    types(): string[] {
        return this.frames.map((frame) => frame.type);
    }
}

function connectionArguments(options: ConnectOptions): { protocols: string[]; headers: Record<string, string> } {
    const headers = { ...options.headers };
    const protocols = [...(options.protocols ?? [])];
    if (options.token !== undefined) {
        if ((options.via ?? "subprotocol") === "subprotocol") protocols.push("bearer", options.token);
        else headers.authorization = `Bearer ${options.token}`;
    }
    return { protocols, headers };
}

export async function connect(url: string, options: ConnectOptions = {}): Promise<TestSocket> {
    const { protocols, headers } = connectionArguments(options);
    const ws = new WebSocket(url, protocols, {
        headers,
        ...(options.autoPong === undefined ? {} : { autoPong: options.autoPong }),
    });
    const socket = new TestSocket(ws);
    await new Promise<void>((resolve, reject) => {
        ws.once("open", () => {
            resolve();
        });
        ws.once("unexpected-response", (_req, response) => {
            reject(new Error(`handshake rejected with ${String(response.statusCode)}`));
        });
        ws.once("error", reject);
    });
    await socket.waitForType("connection.ready");
    return socket;
}

export interface Rejection {
    status: number;
    body: unknown;
    protocol: string | undefined;
}

export async function connectExpectingRejection(url: string, options: ConnectOptions = {}): Promise<Rejection> {
    const { protocols, headers } = connectionArguments(options);
    const ws = new WebSocket(url, protocols, { headers });
    return await new Promise<Rejection>((resolve, reject) => {
        ws.once("open", () => {
            ws.terminate();
            reject(new Error("handshake was accepted"));
        });
        ws.once("unexpected-response", (_req, response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                resolve({
                    status: response.statusCode ?? 0,
                    body: text === "" ? undefined : (JSON.parse(text) as unknown),
                    protocol: response.headers["sec-websocket-protocol"],
                });
            });
        });
        ws.once("error", () => undefined);
    });
}

// Envía un Upgrade crudo con la cabecera que se quiera, para casos que el cliente ws no permite construir.
export function rawUpgrade(
    baseURL: string,
    path: string,
    headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }> {
    return new Promise((resolve, reject) => {
        const req = request(new URL(path, baseURL), {
            headers: {
                connection: "Upgrade",
                upgrade: "websocket",
                "sec-websocket-version": "13",
                "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
                ...headers,
            },
        });
        req.once("response", (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
                resolve({
                    status: response.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString("utf8"),
                    headers: response.headers,
                });
            });
        });
        req.once("upgrade", (response, socket) => {
            socket.destroy();
            resolve({ status: response.statusCode ?? 0, body: "", headers: response.headers });
        });
        req.once("error", reject);
        req.end();
    });
}

// Los frames de un mismo socket llegan en orden: si la sonda llegó, todo lo anterior ya se entregó o nunca se entregará.
export async function flush(hub: RealtimeHub, sockets: { socket: TestSocket; userId: string }[]): Promise<void> {
    for (const { socket, userId } of sockets) {
        const marker = `probe-${userId}-${String(socket.frames.length)}`;
        await hub.publish(
            { kind: "user", userId },
            {
                id: marker,
                type: "balance.changed",
                occurredAt: new Date(0).toISOString(),
                groupId: null,
                data: { cause: marker },
            },
        );
        await socket.waitFor((frames) => frames.some((frame) => frame.id === marker), marker);
    }
}

export function realFrames(socket: TestSocket): Frame[] {
    return socket.frames.filter((frame) => frame.type !== "connection.ready" && !String(frame.id).startsWith("probe-"));
}

export async function waitUntil(condition: () => boolean, label: string): Promise<void> {
    const deadline = Date.now() + WAIT_MS;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${label}`);
        await new Promise<void>((resolve) => setTimeout(resolve, 5));
    }
}
