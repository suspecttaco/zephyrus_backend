import assert from "node:assert/strict";
import type { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { RIG_PASSWORD, startAccountRig } from "./account-rig.js";
import type { AccountRig, AccountRigOptions } from "./account-rig.js";

export const HOUR = 3600;
export const REASON = "Perdió el acceso a su buzón anterior";
export const NEW_EMAIL = "nuevo@example.test";
export const IDENTITY = { reason: REASON, identityVerified: true } as const;

export type Reply = Awaited<ReturnType<AccountRig["call"]>>;

export const detailReason = (reply: Reply): string | undefined =>
    (reply.body.error as { details?: { reason?: string }[] } | undefined)?.details?.[0]?.reason;

export async function supportWorld(rig: AccountRig) {
    const admin = await rig.addUser({ role: UserRole.SYSTEM_ADMIN, verified: true, email: "admin@example.test" });
    const ana = await rig.addUser({ verified: true, email: "ana@example.test" });

    const tokenFor = async (user: User, password: string = RIG_PASSWORD): Promise<string> => {
        const reply = await rig.login(user.email.toString(), password);
        assert.equal(reply.status, 200);
        return String(reply.body.accessToken);
    };
    const asAdmin = async (method: string, path: string, body?: unknown, actor: User = admin) =>
        rig.call(method, path, body, await tokenFor(actor));
    // El barrido se encadena con el que disparan las rutas: al volver, lo pendiente ya se intentó.
    const sweep = async (): Promise<void> => {
        await rig.processor().run();
        await rig.flush();
    };
    const link = (target: User = ana, body: unknown = IDENTITY, actor: User = admin) =>
        asAdmin("POST", `/soporte/usuarios/${target.id}/enlace-contrasena`, body, actor);
    const change = (target: User = ana, extra: Record<string, unknown> = {}, actor: User = admin) =>
        asAdmin(
            "POST",
            `/soporte/usuarios/${target.id}/cambio-correo`,
            { ...IDENTITY, newEmail: NEW_EMAIL, currentPassword: RIG_PASSWORD, ...extra },
            actor,
        );
    const confirm = (token: string) => rig.call("POST", "/auth/email-change/confirm", { token });
    const cancelByToken = (token: string) => rig.call("POST", "/auth/email-change/cancel", { token });
    const mailsTo = (to: string) => rig.mailer.sent.filter((mail) => mail.to === to);
    const tokenTo = (to: string): string => {
        const mail = mailsTo(to).at(-1);
        assert.ok(mail, `no hay correo para ${to}`);
        return rig.tokenOf(mail.text);
    };
    // Solicitud creada y confirmada con el aviso ya enviado al correo anterior.
    const scheduled = async (target: User = ana) => {
        const created = await change(target);
        assert.equal(created.status, 201, JSON.stringify(created.body));
        await sweep();
        assert.equal((await confirm(tokenTo(NEW_EMAIL))).status, 200);
        await sweep();
        return { id: String(created.body.id), cancelToken: tokenTo(target.email.toString()) };
    };
    const stored = async (id: string) => {
        const request = await rig.repos.supportRequestRepository.findById(id);
        assert.ok(request);
        return request;
    };
    const current = async (user: User) => {
        const found = await rig.repos.userRepository.findById(user.id);
        assert.ok(found);
        return found;
    };

    return {
        rig,
        admin,
        ana,
        tokenFor,
        asAdmin,
        sweep,
        link,
        change,
        confirm,
        cancelByToken,
        mailsTo,
        tokenTo,
        scheduled,
        stored,
        current,
    };
}

export type SupportWorld = Awaited<ReturnType<typeof supportWorld>>;

export async function withSupportWorld(
    run: (world: SupportWorld) => Promise<void>,
    options: AccountRigOptions = {},
): Promise<void> {
    const rig = await startAccountRig(options);
    try {
        await run(await supportWorld(rig));
    } finally {
        await rig.close();
    }
}
