import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import type { RealtimeHub } from "../../application/realtime/realtime-hub.js";
import { UnauthenticatedError } from "../../domain/errors.js";
import { extractBearerToken } from "../authenticate.js";
import { HttpError, errorToResponse } from "../http.js";
import { WsConnection } from "./ws-connection.js";

export const REALTIME_PATH = "/api/v1/ws";
export const SUBPROTOCOL = "bearer";

const MAX_CLIENT_MESSAGE_BYTES = 1024;
const SHUTDOWN_GRACE_MS = 1000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const JWT_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 1024 + 64;

const STATUS_TEXT: Record<number, string> = {
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    426: "Upgrade Required",
    429: "Too Many Requests",
    500: "Internal Server Error",
    503: "Service Unavailable",
};

export interface RealtimeServerConfig {
    heartbeatIntervalMs: number;
    maxConnectionsPerUser: number;
    maxBufferedBytes: number;
    allowedOrigins: readonly string[];
}

export interface RealtimeIdentity {
    userId: string;
    tokenId: string;
    expiresAt: Date;
}

export interface RealtimeServerDependencies {
    config: RealtimeServerConfig;
    hub: RealtimeHub;
    authenticateToken: (token: string) => Promise<RealtimeIdentity>;
    now?: () => number;
}

export interface RealtimeServer {
    close(): Promise<void>;
    connectionCount(): number;
}

function reject(socket: Duplex, error: unknown): void {
    const { status: resolved, body } = errorToResponse(error);
    const text = STATUS_TEXT[resolved] ?? "Error";
    const payload = JSON.stringify(body);
    socket.end(
        `HTTP/1.1 ${String(resolved)} ${text}\r\n` +
            "Connection: close\r\n" +
            "Cache-Control: no-store\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            `Content-Length: ${String(Buffer.byteLength(payload))}\r\n\r\n${payload}`,
    );
}

// El token viaja en el subprotocolo (navegador) o en Authorization (Node, k6); la query string nunca se lee.
function extractToken(req: IncomingMessage): string {
    if (req.headersDistinct.authorization !== undefined) return extractBearerToken(req);
    const values = req.headersDistinct["sec-websocket-protocol"];
    if (values?.length !== 1) throw new UnauthenticatedError("unauthenticated");
    const parts = values[0].split(",").map((part) => part.trim());
    const [name, token] = parts;
    if (parts.length !== 2 || name !== SUBPROTOCOL || token.length > MAX_TOKEN_LENGTH || !JWT_TOKEN.test(token)) {
        throw new UnauthenticatedError("unauthenticated");
    }
    return token;
}

function pathOf(req: IncomingMessage): string {
    return (req.url ?? "").split("?", 1)[0];
}

// Canal deshabilitado: sin este oyente un Upgrade caería en Express y recibiría 401 o 404 según la credencial.
export function rejectRealtimeUpgrades(server: Server): void {
    server.on("upgrade", (_req: IncomingMessage, socket: Duplex) => {
        reject(socket, new HttpError(404, "not_found"));
    });
}

export function attachRealtimeServer(server: Server, deps: RealtimeServerDependencies): RealtimeServer {
    const { config, hub, authenticateToken } = deps;
    const now = deps.now ?? (() => Date.now());
    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: MAX_CLIENT_MESSAGE_BYTES,
        handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL) ? SUBPROTOCOL : false),
    });
    const alive = new WeakSet<WebSocket>();
    const expiryTimers = new Set<NodeJS.Timeout>();
    const state = { closing: false };
    // Función y no lectura directa: TypeScript estrecha la propiedad a false tras la primera comprobación.
    const isClosing = (): boolean => state.closing;

    const heartbeat = setInterval(() => {
        for (const client of wss.clients) {
            if (!alive.has(client)) {
                client.terminate();
                continue;
            }
            alive.delete(client);
            client.ping();
        }
    }, config.heartbeatIntervalMs);
    heartbeat.unref();

    async function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
        if (isClosing() || pathOf(req) !== REALTIME_PATH) {
            reject(socket, new HttpError(404, "not_found"));
            return;
        }
        if (req.headers.upgrade?.toLowerCase() !== "websocket") {
            reject(socket, new HttpError(426, "invalid_request"));
            return;
        }
        if (config.allowedOrigins.length > 0 && !config.allowedOrigins.includes(req.headers.origin ?? "")) {
            reject(socket, new HttpError(403, "forbidden"));
            return;
        }
        let identity: RealtimeIdentity;
        try {
            identity = await authenticateToken(extractToken(req));
        } catch (error) {
            reject(socket, error);
            return;
        }
        if (socket.destroyed || isClosing()) return;
        // Comprobación y alta ocurren en el mismo turno: dos handshakes simultáneos no pueden rebasar el límite.
        if (hub.countFor(identity.userId) >= config.maxConnectionsPerUser) {
            reject(socket, new HttpError(429, "too_many_requests"));
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
            register(ws, identity);
        });
    }

    function register(ws: WebSocket, identity: RealtimeIdentity): void {
        const connection = new WsConnection(identity.userId, identity.tokenId, ws, config.maxBufferedBytes);
        const unregister = hub.add(connection);
        alive.add(ws);

        const ttlMs = identity.expiresAt.getTime() - now();
        const expiry = setTimeout(
            () => {
                connection.close(4401, "token expired");
            },
            Math.min(Math.max(ttlMs, 0), MAX_TIMER_MS),
        );
        expiry.unref();
        expiryTimers.add(expiry);

        ws.on("pong", () => {
            alive.add(ws);
        });
        ws.on("message", (_data, isBinary) => {
            if (isBinary) ws.close(1003, "binary messages are not supported");
        });
        // maxPayload excedido llega como error y el cierre 1009 lo envía la propia biblioteca.
        ws.on("error", () => undefined);
        ws.once("close", () => {
            unregister();
            clearTimeout(expiry);
            expiryTimers.delete(expiry);
        });

        ws.send(
            JSON.stringify({
                type: "connection.ready",
                data: { userId: identity.userId, heartbeatIntervalMs: config.heartbeatIntervalMs },
            }),
        );
    }

    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
        handleUpgrade(req, socket, head).catch((error: unknown) => {
            reject(socket, error);
        });
    };
    server.on("upgrade", onUpgrade);

    return {
        connectionCount: () => wss.clients.size,
        async close(): Promise<void> {
            state.closing = true;
            server.off("upgrade", onUpgrade);
            clearInterval(heartbeat);
            for (const timer of expiryTimers) clearTimeout(timer);
            expiryTimers.clear();
            hub.closeAll(1001, "server shutting down");
            const deadline = Date.now() + SHUTDOWN_GRACE_MS;
            while (wss.clients.size > 0 && Date.now() < deadline) {
                await new Promise<void>((resolve) => setTimeout(resolve, 10));
            }
            for (const client of wss.clients) client.terminate();
            await new Promise<void>((resolve) => {
                wss.close(() => {
                    resolve();
                });
            });
        },
    };
}
