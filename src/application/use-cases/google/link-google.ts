import { UniqueConstraintViolationError } from "../../../domain/errors.js";
import type { IRefreshSessionRepository } from "../../../domain/repositories/refresh-session-repository.js";
import type { IUserRepository } from "../../../domain/repositories/user-repository.js";
import type { AccountEmailDispatcher } from "../../account-email.js";
import type { RequestOrigin } from "../../current-password-guard.js";
import type { GoogleLinkRequester } from "../../google-flow-state.js";
import type { GoogleIdentity } from "../../google-identity-provider.js";
import type { GoogleReturnRejection, GoogleReturnResult } from "../../google-return.js";
import type { SecurityAuditRecorder } from "../../security-audit-recorder.js";
import type { TokenRevocationStore } from "../../token-revocation-store.js";
import type { UnitOfWork } from "../../unit-of-work.js";

export type GoogleLinkResult =
    GoogleReturnRejection | "vinculada" | "google_en_uso" | "sesion_no_valida" | "cuenta_ya_vinculada";

export interface LinkGoogleDependencies {
    users: IUserRepository;
    sessions: Pick<IRefreshSessionRepository, "findByAccessTokenId">;
    revocations: Pick<TokenRevocationStore, "isRevoked">;
    unitOfWork: UnitOfWork;
    dispatcher: AccountEmailDispatcher;
    audit: SecurityAuditRecorder;
    now: () => Date;
}

type Attempt = "linked" | "unchanged" | "google_en_uso" | "sesion_no_valida" | "cuenta_ya_vinculada";

export class LinkGoogle {
    constructor(private readonly deps: LinkGoogleDependencies) {}

    async execute(
        requester: GoogleLinkRequester,
        result: GoogleReturnResult,
        origin: RequestOrigin,
    ): Promise<GoogleLinkResult> {
        const { userId } = requester;
        if (result.kind === "rejected") {
            if (result.code === "cancelado") return result.code;
            return this.reject(origin, userId, result.code, result.identifier);
        }
        const { identity } = result;
        if (await this.deps.revocations.isRevoked(requester.tokenId)) {
            return this.reject(origin, userId, "sesion_no_valida", identity.email);
        }
        const attempt = await this.attemptOnce(requester, identity);
        if (attempt === "unchanged") return "vinculada";
        if (attempt !== "linked") return this.reject(origin, userId, attempt, identity.email);
        await this.deps.audit.record({ action: "auth.google_linked", ipAddress: origin.ipAddress, actorId: userId });
        await this.deps.dispatcher.dispatch({ kind: "google_linked", userId });
        return "vinculada";
    }

    // Si otra cuenta se queda con el mismo Google entre la lectura y la escritura, la segunda pasada lo ve.
    private async attemptOnce(requester: GoogleLinkRequester, identity: GoogleIdentity): Promise<Attempt> {
        const attempt = () => this.deps.unitOfWork.run(() => this.link(requester, identity));
        try {
            return await attempt();
        } catch (error) {
            if (!(error instanceof UniqueConstraintViolationError)) throw error;
            return attempt();
        }
    }

    private async link(requester: GoogleLinkRequester, identity: GoogleIdentity): Promise<Attempt> {
        const { users, sessions, now } = this.deps;
        const current = await users.findByIdForUpdate(requester.userId);
        if (!current || current.isDeleted()) return "sesion_no_valida";
        if ((current.credentialsChangedAt?.getTime() ?? null) !== requester.credentialsChangedAt) {
            return "sesion_no_valida";
        }
        // La lista negra solo conoce el token presentado; una familia revocada tras rotar se ve en la sesión.
        const session = await sessions.findByAccessTokenId(current.id, requester.tokenId);
        const at = now();
        if (!session || session.isRevoked() || session.isExpired(at)) return "sesion_no_valida";
        const holder = await users.findByGoogleSubject(identity.subject);
        if (holder && holder.id !== current.id) return "google_en_uso";
        if (current.google) return current.google.subject === identity.subject ? "unchanged" : "cuenta_ya_vinculada";
        await users.save(current.linkGoogle({ subject: identity.subject, email: identity.email, linkedAt: at }));
        return "linked";
    }

    private async reject(
        origin: RequestOrigin,
        actorId: string,
        code: GoogleLinkResult,
        identifier?: string,
    ): Promise<GoogleLinkResult> {
        await this.deps.audit.record({
            action: "auth.google_rejected",
            ipAddress: origin.ipAddress,
            actorId,
            ...(identifier !== undefined && { identifier }),
        });
        return code;
    }
}
