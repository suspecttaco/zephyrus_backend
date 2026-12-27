import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

export const FAKE_GOOGLE_HOST = "127.0.0.1";
const CALLBACK_SUFFIX = "/api/v1/auth/google/callback";
const KEY_ID = "fake-google-key";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_BODY_BYTES = 16 * 1024;
const AUTHORIZATION_FIELDS = ["client_id", "redirect_uri", "state", "nonce", "code_challenge"] as const;

export type FakeGoogleFault =
    | "signature"
    | "alg"
    | "aud"
    | "azp"
    | "iss"
    | "exp"
    | "nonce"
    | "no-sub"
    | "no-email"
    | "token-error"
    | "token-hang";

export interface FakeGoogle {
    issuer: string;
    requests: { token: number };
    // Estropea los tokens que se emitan a partir de ahora; sin argumento vuelve a emitirlos bien.
    setFault(fault?: FakeGoogleFault): void;
    close(): Promise<void>;
}

interface Grant {
    redirectUri: string;
    codeChallenge: string;
    claims: Record<string, unknown>;
}

export async function startFakeGoogle(
    options: { port?: number; clientId?: string; clientSecret?: string } = {},
): Promise<FakeGoogle> {
    const clientId = options.clientId ?? "fake-client";
    const clientSecret = options.clientSecret ?? "fake-secret";
    const keys = await generateKeyPair("RS256");
    const stranger = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(keys.publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" };
    const grants = new Map<string, Grant>();
    const requests = { token: 0 };
    let fault: FakeGoogleFault | undefined;
    let issuer = "";

    const sign = async (claims: Record<string, unknown>): Promise<string> => {
        const now = Math.floor(Date.now() / 1000);
        const payload: Record<string, unknown> = {
            iss: fault === "iss" ? "https://impostor.test" : issuer,
            aud: fault === "aud" ? "otro-cliente" : clientId,
            azp: fault === "azp" ? "otro-cliente" : clientId,
            iat: fault === "exp" ? now - 7200 : now,
            exp: fault === "exp" ? now - 3600 : now + 3600,
            ...claims,
        };
        if (fault === "nonce") payload.nonce = "otro-nonce";
        if (fault === "no-sub") delete payload.sub;
        if (fault === "no-email") delete payload.email;
        const token = new SignJWT(payload);
        if (fault === "alg") {
            return token
                .setProtectedHeader({ alg: "HS256", kid: KEY_ID })
                .sign(new TextEncoder().encode(clientSecret.padEnd(32, "-")));
        }
        const { privateKey } = fault === "signature" ? stranger : keys;
        return token.setProtectedHeader({ alg: "RS256", kid: KEY_ID }).sign(privateKey);
    };

    const authorizationError = (params: URLSearchParams): string | null => {
        if (params.get("client_id") !== clientId) return "client_id desconocido";
        if (!isLoopbackCallback(params.get("redirect_uri"))) return "redirect_uri no permitida";
        if (params.get("code_challenge_method") !== "S256") return "code_challenge_method debe ser S256";
        const missing = AUTHORIZATION_FIELDS.find((name) => !params.get(name));
        return missing ? `falta ${missing}` : null;
    };

    const decide = (form: URLSearchParams, res: ServerResponse): void => {
        const error = authorizationError(form);
        if (error) {
            reply(res, 400, { error });
            return;
        }
        const redirectUri = form.get("redirect_uri") ?? "";
        const target = new URL(redirectUri);
        target.searchParams.set("state", form.get("state") ?? "");
        if (form.get("decision") === "cancel") {
            target.searchParams.set("error", "access_denied");
        } else {
            const email = (form.get("email") ?? "").trim();
            const name = (form.get("name") ?? "").trim();
            const hd = (form.get("hd") ?? "").trim();
            const code = randomBytes(24).toString("base64url");
            grants.set(code, {
                redirectUri,
                codeChallenge: form.get("code_challenge") ?? "",
                claims: {
                    sub: (form.get("sub") ?? "").trim() || randomUUID(),
                    email,
                    email_verified: form.get("email_verified") === "true",
                    nonce: form.get("nonce"),
                    ...(name && { name }),
                    ...(hd && { hd }),
                },
            });
            target.searchParams.set("code", code);
        }
        res.writeHead(303, { location: target.href }).end();
    };

    const exchange = async (form: URLSearchParams, res: ServerResponse): Promise<void> => {
        requests.token += 1;
        if (fault === "token-hang") return;
        if (fault === "token-error") {
            reply(res, 500, { error: "server_error" });
            return;
        }
        if (form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret) {
            reply(res, 401, { error: "invalid_client" });
            return;
        }
        const code = form.get("code") ?? "";
        const grant = grants.get(code);
        grants.delete(code);
        const challenge = createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url");
        const valid =
            grant !== undefined &&
            form.get("grant_type") === "authorization_code" &&
            form.get("redirect_uri") === grant.redirectUri &&
            challenge === grant.codeChallenge;
        if (!valid) {
            reply(res, 400, { error: "invalid_grant" });
            return;
        }
        reply(res, 200, {
            access_token: randomBytes(24).toString("base64url"),
            token_type: "Bearer",
            expires_in: 3600,
            id_token: await sign(grant.claims),
        });
    };

    const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        const url = new URL(req.url ?? "/", issuer);
        const route = `${req.method ?? "GET"} ${url.pathname}`;
        if (route === "GET /authorize") {
            const error = authorizationError(url.searchParams);
            if (error) reply(res, 400, { error });
            else page(res, consentForm(url.searchParams));
        } else if (route === "POST /authorize") {
            decide(await readForm(req), res);
        } else if (route === "POST /token") {
            await exchange(await readForm(req), res);
        } else if (route === "GET /certs") {
            reply(res, 200, { keys: [jwk] });
        } else {
            reply(res, 404, { error: "not_found" });
        }
    };

    const server = createServer((req, res) => {
        handle(req, res).catch(() => {
            res.writeHead(500).end();
        });
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port ?? 0, FAKE_GOOGLE_HOST, resolve);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind the fake Google server");
    issuer = `http://${FAKE_GOOGLE_HOST}:${String(address.port)}`;

    return {
        issuer,
        requests,
        setFault: (next) => {
            fault = next;
        },
        close: () =>
            new Promise<void>((resolve, reject) => {
                server.closeAllConnections();
                server.close((error) => {
                    if (error) reject(error);
                    else resolve();
                });
            }),
    };
}

function isLoopbackCallback(value: string | null): boolean {
    if (!value) return false;
    try {
        const url = new URL(value);
        return LOOPBACK_HOSTS.has(url.hostname) && url.pathname.endsWith(CALLBACK_SUFFIX);
    } catch {
        return false;
    }
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) throw new Error("body too large");
        chunks.push(chunk);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function reply(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(body));
}

function page(res: ServerResponse, html: string): void {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);

function consentForm(params: URLSearchParams): string {
    const hidden = [...params]
        .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
        .join("");
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Google de pruebas</title></head><body>
<h1>Google de pruebas</h1>
<form method="post" action="/authorize">${hidden}
<p><label>Correo <input name="email" type="email" value="persona@gmail.com"></label></p>
<p><label>Nombre <input name="name" type="text" value="Persona de Prueba"></label></p>
<p><label>Identificador (sub) <input name="sub" type="text" value="google-sub-1"></label></p>
<p><label><input name="email_verified" type="checkbox" value="true" checked> Correo verificado</label></p>
<p><label>Dominio de Workspace (hd) <input name="hd" type="text"></label></p>
<p><button type="submit" name="decision" value="continue">Continuar</button>
<button type="submit" name="decision" value="cancel">Cancelar</button></p>
</form></body></html>`;
}
