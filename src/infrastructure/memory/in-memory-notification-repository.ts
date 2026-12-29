import type { SettlementTransition } from "../../domain/entities/settlement-transition.js";
import type { Notification } from "../../domain/entities/notification.js";
import { isUuid } from "../../domain/identifiers.js";
import type {
    INotificationRepository,
    NotificationSearchQuery,
    UnnotifiedWindow,
} from "../../domain/repositories/notification-repository.js";
import type { ISettlementHistoryRepository } from "../../domain/repositories/settlement-history-repository.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type { SnapshotCapable } from "./memory-store.js";
import { paginate, sortedBy } from "./paginate.js";

// Recordatorio: (usuario, clave); liquidación: (historial, usuario); corte: (cuenta, fecha, usuario); deuda del hogar:
// (deuda, hecho, usuario).
// Los nulos nunca se igualan entre sí.
function sameNaturalKey(stored: Notification, candidate: Notification): boolean {
    if (stored.userId !== candidate.userId) return false;
    if (candidate.dueDate !== null) return stored.dueDate !== null && stored.originKey === candidate.originKey;
    if (candidate.householdDebtId !== null) {
        return stored.householdDebtId === candidate.householdDebtId && stored.originKey === candidate.originKey;
    }
    if (candidate.accountId !== null) {
        return stored.accountId === candidate.accountId && stored.cutOffDate === candidate.cutOffDate;
    }
    return stored.historyEntryId !== null && stored.historyEntryId === candidate.historyEntryId;
}

export class InMemoryNotificationRepository implements INotificationRepository, SnapshotCapable {
    private notifications: Notification[] = [];
    private saved: Notification[] | null = null;

    constructor(
        private readonly history: Pick<ISettlementHistoryRepository, "findCreatedBetween">,
        // Una entrada cuyos destinatarios eliminaron su cuenta no tendrá aviso nunca: no debe ocupar el lote.
        private readonly unreachable: (entry: SettlementTransition) => Promise<boolean> = () => Promise.resolve(false),
    ) {}

    createMany(notifications: Notification[]): Promise<number> {
        let inserted = 0;
        for (const notification of notifications) {
            const taken = this.notifications.some((stored) => sameNaturalKey(stored, notification));
            if (taken) continue;
            this.notifications.push(notification);
            inserted += 1;
        }
        return Promise.resolve(inserted);
    }

    deleteByUser(userId: string): Promise<void> {
        this.notifications = this.notifications.filter((notification) => notification.userId !== userId);
        return Promise.resolve();
    }

    findByHouseholdDebts(debtIds: readonly string[]): Promise<Notification[]> {
        const wanted = new Set(debtIds);
        return Promise.resolve(
            this.notifications.filter(
                (notification) => notification.householdDebtId !== null && wanted.has(notification.householdDebtId),
            ),
        );
    }

    saveMessages(notifications: readonly Notification[]): Promise<void> {
        const changed = new Map(notifications.map((notification) => [notification.id, notification]));
        this.notifications = this.notifications.map((stored) => changed.get(stored.id) ?? stored);
        return Promise.resolve();
    }

    search(query: NotificationSearchQuery): Promise<Page<Notification>> {
        const matching = this.notifications.filter(
            (notification) =>
                notification.userId === query.userId &&
                (query.read === undefined || notification.isRead() === query.read) &&
                (query.type === undefined || notification.type === query.type),
        );
        return Promise.resolve(
            paginate(
                sortedBy(matching, (notification) => notification.createdAt.getTime(), "desc"),
                query,
            ),
        );
    }

    countUnread(userId: string): Promise<number> {
        return Promise.resolve(
            this.notifications.filter((notification) => notification.userId === userId && !notification.isRead())
                .length,
        );
    }

    findOwned(id: string, userId: string): Promise<Notification | null> {
        const index = this.indexOwned(id, userId);
        return Promise.resolve(index === -1 ? null : this.notifications[index]);
    }

    markRead(id: string, userId: string, at: Date): Promise<Notification | null> {
        const index = this.indexOwned(id, userId);
        if (index === -1) return Promise.resolve(null);
        const read = this.notifications[index].markRead(at);
        this.notifications[index] = read;
        return Promise.resolve(read);
    }

    markAllRead(userId: string, at: Date): Promise<number> {
        let updated = 0;
        this.notifications = this.notifications.map((notification) => {
            if (notification.userId !== userId || notification.isRead()) return notification;
            updated += 1;
            return notification.markRead(at);
        });
        return Promise.resolve(updated);
    }

    async findUnnotifiedEntryIds(window: UnnotifiedWindow): Promise<string[]> {
        const notified = new Set(this.notifications.map((notification) => notification.historyEntryId));
        const entries = await this.history.findCreatedBetween(window.after, window.before);
        const pending: string[] = [];
        for (const entry of entries) {
            if (pending.length >= window.limit) break;
            if (notified.has(entry.id) || (await this.unreachable(entry))) continue;
            pending.push(entry.id);
        }
        return pending;
    }

    snapshot(): void {
        this.saved = [...this.notifications];
    }

    rollback(): void {
        if (this.saved) {
            this.notifications = this.saved;
            this.saved = null;
        }
    }

    // Un id mal formado nunca coincide: el repositorio de Postgres lo resuelve igual, sin consultar.
    private indexOwned(id: string, userId: string): number {
        if (!isUuid(id)) return -1;
        const wanted = id.toLowerCase();
        return this.notifications.findIndex(
            (notification) => notification.id.toLowerCase() === wanted && notification.userId === userId,
        );
    }
}
