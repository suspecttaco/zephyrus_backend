import { configureLogging } from "../../src/application/logging/logger.js";
import { captureConsole } from "./auth-support.js";

export const SENTINELS = {
    registerPassword: "SentRegPw-7f3a91c2",
    wrongPassword: "SentWrongPw-4b8e02d1",
    userEmail: "centinela.usuario@sentinel-mail.test",
    queryEmail: "centinela.query@sentinel-mail.test",
    invalidBearer: "SentInvalidBearer-91ac55e0",
    cookie: "SentCookie-3d2f77b9",
    bodyToken: "SentBodyToken-c10e6a48",
    bodyPassword: "SentBodyPw-58ad9e13",
    headerAttack: "SentHeaderAttack-e7710b3c",
    connection: "SentDbPass-0a9c4e77",
    fakeJwtSignature: "SentJwtSig-b6d3f1a2",
} as const;

export const FAKE_JWT = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjZW50aW5lbGEifQ.${SENTINELS.fakeJwtSignature}`;
export const LEAKY_MESSAGE = `no conecta postgres://app:${SENTINELS.connection}@db.interna:5432/app con ${FAKE_JWT}`;

export interface RunningTarget {
    baseURL: string;
    close: () => Promise<void>;
}

export interface SentinelRun {
    output: string;
    accessToken: string;
}

const JSON_HEADERS = { "content-type": "application/json" };
const drain = async (response: Response): Promise<Response> => {
    await response.arrayBuffer();
    return response;
};

export async function sentinelTraffic(baseURL: string): Promise<string> {
    const post = (path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
        fetch(`${baseURL}/api/v1${path}`, {
            method: "POST",
            headers: { ...JSON_HEADERS, ...headers },
            body: JSON.stringify(body),
        });
    const credentials = { email: SENTINELS.userEmail, password: SENTINELS.registerPassword };
    await drain(await post("/auth/register", { ...credentials, name: "Centinela" }));
    await drain(await post("/auth/register", { ...credentials, name: "Centinela" }));
    await drain(await post("/auth/login", { email: SENTINELS.userEmail, password: SENTINELS.wrongPassword }));
    const login = await post("/auth/login", credentials);
    const { accessToken } = (await login.json()) as { accessToken: string };
    const authed = { authorization: `Bearer ${accessToken}` };
    await drain(await fetch(`${baseURL}/api/v1/auth/me`, { headers: authed }));
    await drain(
        await fetch(`${baseURL}/api/v1/auth/me`, { headers: { authorization: `Bearer ${SENTINELS.invalidBearer}` } }),
    );
    await drain(
        await fetch(`${baseURL}/api/v1/auth/me`, { headers: { ...authed, cookie: `sid=${SENTINELS.cookie}` } }),
    );
    await drain(
        await post("/auth/login", {
            email: "otro@sentinel-mail.test",
            password: SENTINELS.wrongPassword,
            token: SENTINELS.bodyToken,
            clave: SENTINELS.bodyPassword,
        }),
    );
    await drain(await fetch(`${baseURL}/api/v1/health?email=${SENTINELS.queryEmail}`));
    await drain(
        await fetch(`${baseURL}/api/v1/health`, {
            headers: { "x-request-id": `${SENTINELS.headerAttack} {"event":"access_denied"}` },
        }),
    );
    await drain(await fetch(`${baseURL}/api/v1/accounts/cualquiera`, { headers: authed }));
    await drain(await post("/auth/logout", {}, authed));
    return accessToken;
}

export async function captureSentinelRun(start: () => Promise<RunningTarget>): Promise<SentinelRun> {
    const target = await start();
    const capture = captureConsole();
    configureLogging({ level: "debug" });
    try {
        const accessToken = await sentinelTraffic(target.baseURL);
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { output: capture.output(), accessToken };
    } finally {
        configureLogging({ level: "info" });
        capture.restore();
        await target.close();
    }
}
