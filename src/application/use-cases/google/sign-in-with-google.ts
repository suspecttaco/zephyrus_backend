import { randomUUID } from "node:crypto";
import { User } from "../../../domain/entities/user.js";
import { UniqueConstraintViolationError } from "../../../domain/errors.js";
import { isGoogleAuthoritative } from "../../../domain/google-identity.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { GoogleIdentity } from "../../google-identity-provider.js";
import type { GoogleReturnRejection, GoogleReturnResult } from "../../google-return.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { UnitOfWork } from "../../unit-of-work.js";
import type { VerificationSender } from "../../verification-sender.js";

const NAME_MAX_LENGTH = 100;

export type GoogleRejection = GoogleReturnRejection | "sesion_expirada" | "cuenta_existente" | "cuenta_ya_vinculada";

export type GoogleSignInOutcome =
    { kind: "signed_in"; user: User; created: boolean } | { kind: "rejected"; code: GoogleRejection };

type Resolution =
    | { kind: "returning" | "linked" | "created"; user: User }
    | { kind: "refused"; code: "cuenta_existente" | "cuenta_ya_vinculada"; userId: string };

export interface SignInWithGoogleDependencies {
    users: IUserRepository;
    unitOfWork: UnitOfWork;
    verification: Pick<VerificationSender, "request">;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

export class SignInWithGoogle {
    constructor(private readonly deps: SignInWithGoogleDependencies) {}

    async execute(result: GoogleReturnResult, origin: RequestOrigin): Promise<GoogleSignInOutcome> {
        if (result.kind === "rejected") {
            if (result.code === "cancelado") return { kind: "rejected", code: result.code };
            return this.reject(origin, result.code, result.identifier);
        }
        const { identity } = result;
        const resolution = await this.resolveOnce(identity);
        if (resolution.kind === "refused") {
            return this.reject(origin, resolution.code, identity.email, resolution.userId);
        }
        await this.announce(resolution, origin);
        return { kind: "signed_in", user: resolution.user, created: resolution.kind === "created" };
    }

    // Dos retornos a la vez de la misma identidad: quien pierde la unicidad resuelve de nuevo y entra en la cuenta creada.
    private async resolveOnce(identity: GoogleIdentity): Promise<Resolution> {
        const attempt = () => this.deps.unitOfWork.run(() => this.resolve(identity));
        try {
            return await attempt();
        } catch (error) {
            if (!(error instanceof UniqueConstraintViolationError)) throw error;
            return attempt();
        }
    }

    private async resolve(identity: GoogleIdentity): Promise<Resolution> {
        const { users, now } = this.deps;
        const holder = await users.findByGoogleSubject(identity.subject);
        if (holder) {
            const current = await users.findByIdForUpdate(holder.id);
            if (current && !current.isDeleted() && current.google?.subject === identity.subject) {
                return { kind: "returning", user: current };
            }
        }
        const sameEmail = await users.findByEmail(identity.email);
        const current = sameEmail ? await users.findByIdForUpdate(sameEmail.id) : null;
        if (current) return this.join(current, identity);

        const created = this.newAccount(identity, now());
        await users.save(created);
        return { kind: "created", user: created };
    }

    private async join(current: User, identity: GoogleIdentity): Promise<Resolution> {
        if (current.google) {
            return current.google.subject === identity.subject
                ? { kind: "returning", user: current }
                : { kind: "refused", code: "cuenta_ya_vinculada", userId: current.id };
        }
        // Sin correo confirmado, la cuenta pudo crearla otra persona con este correo y conservar su contraseña.
        if (current.isDeleted() || !current.emailVerifiedAt || !isGoogleAuthoritative(identity)) {
            return { kind: "refused", code: "cuenta_existente", userId: current.id };
        }
        const linked = current.linkGoogle({
            subject: identity.subject,
            email: identity.email,
            linkedAt: this.deps.now(),
        });
        await this.deps.users.save(linked);
        return { kind: "linked", user: linked };
    }

    private newAccount(identity: GoogleIdentity, at: Date): User {
        const given = identity.name?.trim() ?? "";
        const name = (given === "" ? identity.email.split("@")[0] : given).slice(0, NAME_MAX_LENGTH);
        const user = User.create({ id: randomUUID(), email: identity.email, passwordHash: null, name }).linkGoogle({
            subject: identity.subject,
            email: identity.email,
            linkedAt: at,
        });
        return isGoogleAuthoritative(identity) ? user.verifyEmail(at) : user;
    }

    private async announce(
        { kind, user }: { kind: "returning" | "linked" | "created"; user: User },
        origin: RequestOrigin,
    ): Promise<void> {
        const { audit, dispatcher, verification } = this.deps;
        const { ipAddress } = origin;
        if (kind === "created") {
            await audit.record({ action: "auth.register_succeeded", ipAddress, actorId: user.id });
            if (!user.emailVerifiedAt) await verification.request(user, origin.ip, ipAddress);
            return;
        }
        if (kind === "linked") {
            await audit.record({ action: "auth.google_linked", ipAddress, actorId: user.id });
            await dispatcher.dispatch({ kind: "google_linked", userId: user.id });
        }
        await audit.record({ action: "auth.login_succeeded", ipAddress, actorId: user.id });
    }

    private async reject(
        origin: RequestOrigin,
        code: GoogleRejection,
        identifier?: string,
        actorId: string | null = null,
    ): Promise<GoogleSignInOutcome> {
        await this.deps.audit.record({
            action: "auth.google_rejected",
            ipAddress: origin.ipAddress,
            actorId,
            ...(identifier !== undefined && { identifier }),
        });
        return { kind: "rejected", code };
    }
}
