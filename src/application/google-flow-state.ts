import { createHmac, timingSafeEqual } from "node:crypto";

export const GOOGLE_FLOW_TTL_SECONDS = 600;

// Quién pidió vincular: el retorno llega sin Authorization y tiene que comprobar que esa sesión sigue en pie.
export interface GoogleLinkRequester {
    userId: string;
    tokenId: string;
    credentialsChangedAt: number | null;
}

export type GoogleFlowState = { state: string; nonce: string; codeVerifier: string; exp: number } & (
    { intent: "login" } | ({ intent: "link" } & GoogleLinkRequester)
);

export function deriveGoogleFlowKey(secret: Uint8Array): Buffer {
    return createHmac("sha256", secret).update("zephyrus:google-flow:v1").digest();
}

function signature(key: Buffer, payload: string): Buffer {
    return createHmac("sha256", key).update(payload).digest();
}

// Sin tabla: la cookie firmada lleva todo el estado y el código de Google ya es de un solo uso.
export function sealGoogleFlow(key: Buffer, flow: GoogleFlowState): string {
    const payload = Buffer.from(JSON.stringify(flow), "utf8").toString("base64url");
    return `${payload}.${signature(key, payload).toString("base64url")}`;
}

export function openGoogleFlow(key: Buffer, sealed: string, now: Date): GoogleFlowState | null {
    const [payload, mac, ...rest] = sealed.split(".");
    if (!payload || !mac || rest.length > 0) return null;
    const expected = signature(key, payload);
    const actual = Buffer.from(mac, "base64url");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    // La firma ya garantiza que el contenido lo escribió este servidor.
    const flow = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as GoogleFlowState;
    return flow.exp > Math.floor(now.getTime() / 1000) ? flow : null;
}

export function sameState(expected: string, received: string): boolean {
    const left = Buffer.from(expected);
    const right = Buffer.from(received);
    return left.length === right.length && timingSafeEqual(left, right);
}
