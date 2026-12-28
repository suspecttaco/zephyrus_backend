import { randomUUID } from "node:crypto";
import { AccountTokenPurpose, newAccountToken } from "../domain/entities/account-token.js";
import { RefreshRevocationReason } from "../domain/entities/refresh-session.js";
import { SupportFailure, SupportStatus } from "../domain/entities/support-request.js";
import type { SupportRequest } from "../domain/entities/support-request.js";
import { UniqueConstraintViolationError } from "../domain/errors.js";
import { UserRole } from "../domain/enums.js";
import { generateRefreshToken as generateAccountToken, hashRefreshToken } from "../domain/refresh-token.js";
import type { IAccountTokenRepository } from "../domain/repositories/account-token-repository.js";
import type { User } from "../domain/entities/user.js";
import type { ISupportRequestRepository } from "../domain/repositories/support-request-repository.js";
import type { IUserRepository } from "../domain/repositories/user-repository.js";
import { maskEmail } from "../domain/value-objects/email.js";
import type { DomainEventRecorder } from "./domain-event-recorder.js";
import { log } from "./logging/logger.js";
import type { AccessTokenRef, SessionRevoker } from "./session-revoker.js";
import type { SupportEmailKind, SupportMail } from "./support-email.js";
import { changeBlocker, closeSupportRequest, lockSupportAccount, recordSupportEvent } from "./support-requests.js";
import type { UnitOfWork } from "./unit-of-work.js";
import type { ReconcileReport } from "./use-cases/notifications/reconcile-notifications.js";

export const SUPPORT_SWEEP_INTERVAL_MS = 60_000;
const BATCH_SIZE = 50;
const PURGE_LIMIT = 50;

export interface AccountSupportProcessorDependencies {
    requests: ISupportRequestRepository;
    users: IUserRepository;
    accountTokens: IAccountTokenRepository;
    unitOfWork: UnitOfWork;
    events: DomainEventRecorder;
    revoker: SessionRevoker;
    // Sin envío de correo las solicitudes solo caducan o se aplican.
    mail?: SupportMail;
    now: () => Date;
    onApplied?: (userId: string) => void;
}

interface Outgoing {
    kind: SupportEmailKind;
    to: string;
    link: string | null;
    maskedEmail: string | null;
}

interface Pending {
    kind: SupportEmailKind;
    to: string;
    // Sin enlace para los avisos que no piden nada.
    link?: { purpose: AccountTokenPurpose; path: string };
}

type Step =
    | { type: "send"; request: SupportRequest; emails: Outgoing[] }
    | { type: "applied"; userId: string; revoked: AccessTokenRef[] }
    | { type: "done" };

const DONE: Step = { type: "done" };

export class AccountSupportProcessor {
    private tail: Promise<unknown> = Promise.resolve();
    private stopped = false;

    constructor(private readonly deps: AccountSupportProcessorDependencies) {}

    // Los barridos de este proceso no se solapan: quien espera `run` sabe que lo pendiente ya se intentó.
    run(control: { shouldStop?: () => boolean } = {}): Promise<ReconcileReport> {
        const shouldStop = () => this.stopped || (control.shouldStop?.() ?? false);
        const next = this.tail.then(() => this.sweep({ shouldStop }));
        this.tail = next.catch(() => undefined);
        return next;
    }

    kick(): void {
        void this.run().catch((error: unknown) => {
            this.logFailure(error);
        });
    }

    drain(): Promise<void> {
        return this.tail.then(() => undefined);
    }

    stop(): Promise<void> {
        this.stopped = true;
        return this.drain();
    }

    // Seguro entre procesos: cada paso se reclama bajo el bloqueo de la cuenta.
    async sweep(control: { shouldStop?: () => boolean } = {}): Promise<ReconcileReport> {
        const due = await this.deps.requests.listDue(this.deps.now(), BATCH_SIZE);
        const report = { found: due.length, enqueued: 0, duplicates: 0, failed: 0 };
        for (const request of due) {
            if (control.shouldStop?.()) break;
            try {
                if (await this.process(request.id)) report.enqueued += 1;
            } catch (error) {
                report.failed += 1;
                this.logFailure(error);
            }
        }
        return report;
    }

    private async process(id: string): Promise<boolean> {
        const step = await this.advance(id);
        if (step.type === "send") return this.send(step.request, step.emails);
        if (step.type === "done") return false;
        await this.deps.revoker.blacklist(step.revoked);
        this.deps.onApplied?.(step.userId);
        return this.process(id);
    }

    private async advance(id: string): Promise<Step> {
        try {
            return await this.deps.unitOfWork.run(() => this.transition(id));
        } catch (error) {
            if (!(error instanceof UniqueConstraintViolationError)) throw error;
            // Otra cuenta tomó el correo entre la comprobación y la escritura: la transacción anterior no dejó nada.
            await this.deps.unitOfWork.run(async () => {
                const current = await this.locked(id);
                if (current?.request.status !== SupportStatus.SCHEDULED) return;
                await this.fail(current.request, SupportFailure.EMAIL_TAKEN);
            });
            return DONE;
        }
    }

    private async locked(id: string) {
        const found = await this.deps.requests.findById(id);
        if (!found) return null;
        const user = await lockSupportAccount(this.deps.users, found.userId);
        const request = await this.deps.requests.findById(id);
        return request ? { request, user } : null;
    }

    private async transition(id: string): Promise<Step> {
        const current = await this.locked(id);
        const now = this.deps.now();
        if (!current?.request.isDue(now)) return DONE;
        const { request, user } = current;
        const deadline = request.deliveryDeadline();
        const late = deadline !== null && deadline <= now;
        switch (request.status) {
            case SupportStatus.PENDING:
                if (late) return this.fail(request, SupportFailure.UNDELIVERABLE);
                if (!user || user.isDeleted() || user.role === UserRole.SYSTEM_ADMIN) {
                    return this.fail(request, SupportFailure.ACCOUNT_UNAVAILABLE);
                }
                return this.claim(request, [
                    {
                        kind: "support_password_link",
                        to: user.email.toString(),
                        link: { purpose: AccountTokenPurpose.RESET_PASSWORD, path: "/restablecer-contrasena" },
                    },
                ]);
            case SupportStatus.AWAITING_CONFIRMATION:
                if (late) {
                    await closeSupportRequest(this.deps, request.expire(now), now, this.byRequester(request));
                    return DONE;
                }
                if (request.newEmail === null) return DONE;
                return this.claim(request, [
                    {
                        kind: "support_confirm_email",
                        to: request.newEmail,
                        link: { purpose: AccountTokenPurpose.SUPPORT_CONFIRM_EMAIL, path: "/confirmar-correo-nuevo" },
                    },
                ]);
            case SupportStatus.SCHEDULED:
                if (request.noticeSentAt !== null) return this.apply(request, user);
                if (late) return this.fail(request, SupportFailure.NOTICE_UNDELIVERABLE);
                return this.claim(request, [
                    {
                        kind: "support_email_notice",
                        to: request.previousEmail,
                        link: { purpose: AccountTokenPurpose.SUPPORT_CANCEL_EMAIL, path: "/cancelar-cambio-correo" },
                    },
                ]);
            case SupportStatus.APPLIED:
                return this.announce(request, user, late);
            default:
                return DONE;
        }
    }

    private async announce(request: SupportRequest, user: User | null, late: boolean): Promise<Step> {
        const { requests } = this.deps;
        if (late || !user || user.isDeleted()) {
            if (late) log.error("mail_send_failed", { kind: "support_email_applied" });
            await requests.save(request.abandonDelivery());
            return DONE;
        }
        const pending: Pending[] = [];
        let current = request;
        if (current.previousNoticePending) {
            pending.push({ kind: "support_email_changed", to: current.previousEmail });
        }
        if (current.deliveredAt === null) {
            // Si el correo volvió a cambiar, el enlace para el nuevo ya no tiene destinatario.
            if (user.email.toString() === current.newEmail) {
                pending.push({
                    kind: "support_email_applied",
                    to: current.newEmail,
                    link: { purpose: AccountTokenPurpose.RESET_PASSWORD, path: "/restablecer-contrasena" },
                });
            } else {
                current = current.delivered(this.deps.now());
                await requests.save(current);
            }
        }
        return pending.length === 0 ? DONE : this.claim(current, pending);
    }

    private async claim(request: SupportRequest, pending: readonly Pending[]): Promise<Step> {
        const { requests, accountTokens, mail } = this.deps;
        const now = this.deps.now();
        if (!mail) {
            await requests.save(request.postpone(now));
            return DONE;
        }
        const claimed = request.claimDelivery(now);
        await requests.save(claimed);
        const emails: Outgoing[] = [];
        for (const { kind, to, link } of pending) {
            if (!(await mail.consumeDailyQuota())) {
                log.error("mail_daily_cap_reached", { kind });
                break;
            }
            let url: string | null = null;
            if (link) {
                const token = generateAccountToken();
                await accountTokens.deleteExpired(now, PURGE_LIMIT);
                await accountTokens.insert(
                    newAccountToken({
                        id: randomUUID(),
                        userId: request.userId,
                        purpose: link.purpose,
                        tokenHash: hashRefreshToken(token),
                        email: to,
                        now,
                    }),
                );
                url = `${mail.publicUrl}${link.path}#token=${token}`;
            }
            const maskedEmail =
                kind === "support_email_notice" && request.newEmail !== null ? maskEmail(request.newEmail) : null;
            emails.push({ kind, to, link: url, maskedEmail });
        }
        return emails.length === 0 ? DONE : { type: "send", request: claimed, emails };
    }

    private async send(claimed: SupportRequest, emails: readonly Outgoing[]): Promise<boolean> {
        const { mail, requests } = this.deps;
        if (!mail) return false;
        let sent = false;
        for (const email of emails) {
            try {
                await mail.mailer.send({
                    to: email.to,
                    ...mail.compose(email.kind, { link: email.link, maskedEmail: email.maskedEmail }),
                });
            } catch {
                log.warn("mail_send_failed", { kind: email.kind, attempt: claimed.deliveryAttempts });
                continue;
            }
            sent = true;
            await this.deps.unitOfWork.run(async () => {
                const request = (await this.locked(claimed.id))?.request;
                // Cancelada o movida mientras salía el correo: no hay plazo que abrir.
                if (request?.status !== claimed.status) return;
                if (email.kind === "support_email_changed") {
                    if (request.previousNoticePending) await requests.save(request.previousNotified());
                } else if (request.deliveredAt === null) {
                    await requests.save(request.delivered(this.deps.now()));
                }
            });
        }
        return sent;
    }

    private async apply(
        request: SupportRequest,
        user: Awaited<ReturnType<IUserRepository["findById"]>>,
    ): Promise<Step> {
        const { users, accountTokens, revoker, requests, events } = this.deps;
        const now = this.deps.now();
        const blocker = await changeBlocker(users, request, user);
        if (blocker !== null || !user || request.newEmail === null) {
            return this.fail(request, blocker ?? SupportFailure.ACCOUNT_UNAVAILABLE);
        }
        const applied = request.apply(now, user.emailVerifiedAt !== null);
        await users.save(user.withSupportEmail(request.newEmail, now));
        const revoked = await revoker.revokeAllForUser(user.id, RefreshRevocationReason.ADMIN);
        await accountTokens.invalidate(user.id, now);
        await requests.save(applied);
        await recordSupportEvent(events, applied, this.byRequester(applied));
        return { type: "applied", userId: user.id, revoked };
    }

    private async fail(request: SupportRequest, reason: SupportFailure): Promise<Step> {
        const now = this.deps.now();
        await closeSupportRequest(this.deps, request.fail(reason, now), now, this.byRequester(request));
        return DONE;
    }

    private byRequester(request: SupportRequest) {
        return { ownerUserId: request.requestedBy, ipAddress: null };
    }

    private logFailure(error: unknown): void {
        log.error("reconcile_sweep_failed", {
            sweep: "account_support",
            error: error instanceof Error ? error.constructor.name : "unknown",
        });
    }
}
