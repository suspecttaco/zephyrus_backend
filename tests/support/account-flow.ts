import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { newAccountToken } from "../../src/domain/entities/account-token.js";
import type { AccountTokenPurpose } from "../../src/domain/entities/account-token.js";
import { generateRefreshToken, hashRefreshToken } from "../../src/domain/refresh-token.js";
import type { IAccountTokenRepository } from "../../src/domain/repositories/account-token-repository.js";
import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";

export type FlowSend = (method: string, path: string, token?: string, body?: unknown) => Promise<Response>;

export interface FlowRepositories {
    userRepository: IUserRepository;
    accountTokenRepository: IAccountTokenRepository;
}

const PASSWORD = "clave-segura-1";
const NEXT_PASSWORD = "clave-segura-2";

// Recorre éxitos y rechazos de las rutas de la cuenta sobre una app cualquiera; las usan las pruebas de contrato.
export async function accountFlow(send: FlowSend, repos: FlowRepositories): Promise<void> {
    const run = randomUUID().slice(0, 8);
    const email = `cuenta-${run}@example.test`;
    const step = async (status: number, ...request: Parameters<FlowSend>): Promise<Record<string, unknown>> => {
        const response = await send(...request);
        const text = await response.text();
        assert.equal(response.status, status, `${request[0]} ${request[1]} ${text}`);
        return (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    };
    const issue = async (purpose: AccountTokenPurpose): Promise<string> => {
        const user = await repos.userRepository.findByEmail(email);
        assert.ok(user);
        const token = generateRefreshToken();
        const tokenHash = hashRefreshToken(token);
        const record = { id: randomUUID(), userId: user.id, purpose, tokenHash, email, now: new Date() };
        await repos.accountTokenRepository.insert(newAccountToken(record));
        return token;
    };
    const login = async (password: string): Promise<{ accessToken: string; user: { id: string } }> =>
        (await step(200, "POST", "/api/v1/auth/login", undefined, { email, password })) as {
            accessToken: string;
            user: { id: string };
        };

    await step(201, "POST", "/api/v1/auth/register", undefined, { email, password: PASSWORD, name: "Cuenta" });
    const session = await login(PASSWORD);
    await step(429, "POST", "/api/v1/auth/email-verification", session.accessToken, {});

    const confirm = "/api/v1/auth/email-verification/confirm";
    await step(204, "POST", confirm, undefined, { token: await issue("verify_email") });
    await step(202, "POST", "/api/v1/auth/email-verification", session.accessToken, {});
    await step(422, "POST", confirm, undefined, { token: "falso" });

    const self = `/api/v1/usuarios/${session.user.id}`;
    const nextEmail = { email: `otra-${run}@example.test` };
    await step(422, "PATCH", self, session.accessToken, nextEmail);
    // Estas apps no envían correo: el código no se exige.
    const codeRequest = { purpose: "password", currentPassword: PASSWORD };
    await step(204, "POST", "/api/v1/auth/change-code", session.accessToken, codeRequest);

    const change = "/api/v1/auth/password";
    const wrong = { currentPassword: "no-es-la-clave-1", newPassword: NEXT_PASSWORD };
    await step(422, "POST", change, session.accessToken, wrong);
    await step(200, "POST", change, session.accessToken, { currentPassword: PASSWORD, newPassword: NEXT_PASSWORD });

    const recovery = "/api/v1/auth/password-recovery";
    await step(202, "POST", recovery, undefined, { email });
    await step(429, "POST", recovery, undefined, { email });
    const reset = `${recovery}/confirm`;
    await step(204, "POST", reset, undefined, { token: await issue("reset_password"), newPassword: PASSWORD });
    await step(422, "POST", reset, undefined, { token: "falso", newPassword: PASSWORD });

    const leaving = { email: `baja-${run}@example.test`, password: PASSWORD, name: "Baja" };
    const gone = await step(201, "POST", "/api/v1/auth/register", undefined, leaving);
    const own = "/api/v1/auth/account-deletion";
    await step(200, "GET", own, String(gone.accessToken));
    await step(204, "POST", own, String(gone.accessToken), { currentPassword: PASSWORD });

    const fresh = await login(PASSWORD);
    for (let index = 0; index < 5; index += 1) await step(422, "POST", change, fresh.accessToken, wrong);
    await step(429, "POST", change, fresh.accessToken, wrong);
    await step(429, "PATCH", self, fresh.accessToken, { ...nextEmail, currentPassword: PASSWORD });

    for (let index = 0; index < 8; index += 1) await send("POST", confirm, undefined, { token: "falso" });
    await step(429, "POST", confirm, undefined, { token: "falso" });
    await step(429, "POST", reset, undefined, { token: "falso", newPassword: PASSWORD });
}
