import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { describeFailure } from "../../describe-failure.js";
import { buildAuthorizationUrl } from "../authorization-url.js";
import { GOOGLE_TOKEN_URL } from "../gmail-mailer.js";

const WAIT_MS = 300_000;

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is required`);
    return value;
}

function waitForCode(state: string): Promise<{ code: Promise<string>; redirectUri: string }> {
    return new Promise((ready) => {
        let resolve!: (code: string) => void;
        let reject!: (error: Error) => void;
        const code = new Promise<string>((done, fail) => {
            resolve = done;
            reject = fail;
        });
        const server = createServer((req, res) => {
            const url = new URL(req.url ?? "/", "http://127.0.0.1");
            const received = url.searchParams.get("code");
            if (url.searchParams.get("state") !== state) {
                res.writeHead(404).end();
                return;
            }
            res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
            res.end("Listo. Puedes cerrar esta ventana y volver a la terminal.");
            clearTimeout(timer);
            server.close();
            if (received) resolve(received);
            else reject(new Error("authorization was not granted"));
        });
        const timer = setTimeout(() => {
            server.close();
            reject(new Error("timed out waiting for the authorization"));
        }, WAIT_MS);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = typeof address === "object" && address !== null ? address.port : 0;
            ready({ code, redirectUri: `http://127.0.0.1:${String(port)}` });
        });
    });
}

async function main(): Promise<void> {
    const clientId = required("GMAIL_CLIENT_ID");
    const clientSecret = required("GMAIL_CLIENT_SECRET");
    const state = randomBytes(16).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const { code, redirectUri } = await waitForCode(state);
    const url = buildAuthorizationUrl({
        clientId,
        redirectUri,
        state,
        codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    });
    console.log(`Abre esta dirección con la cuenta emisora:\n\n${url}\n`);
    const response = await fetch(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            client_secret: clientSecret,
            code: await code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
        }).toString(),
    });
    const body = (await response.json()) as { refresh_token?: string; error?: string };
    if (!body.refresh_token) {
        throw new Error(`google did not return a refresh token (${body.error ?? String(response.status)})`);
    }
    console.log(`GMAIL_REFRESH_TOKEN=${body.refresh_token}`);
}

main().catch((error: unknown) => {
    console.error(describeFailure(error));
    process.exitCode = 1;
});
