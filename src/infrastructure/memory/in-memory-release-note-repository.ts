import { civilToIso, type CivilDate } from "../../domain/civil-date.js";
import type { ReleaseNote } from "../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import { UniqueConstraintViolationError } from "../../domain/errors.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IReleaseNoteRepository,
    PendingReleaseNotes,
    ReleaseNoteSearchQuery,
} from "../../domain/repositories/release-note-repository.js";
import { MemoryStore, type SnapshotCapable } from "./memory-store.js";
import { paginate } from "./paginate.js";

function byDate(left: ReleaseNote, right: ReleaseNote): number {
    return civilToIso(left.date).localeCompare(civilToIso(right.date));
}

export class InMemoryReleaseNoteRepository implements IReleaseNoteRepository, SnapshotCapable {
    // ReleaseNote es inmutable: guardar y entregar la misma instancia no permite alterar lo almacenado.
    private readonly notes = new MemoryStore<ReleaseNote>();
    private readonly seen = new MemoryStore<Date>();

    constructor(private readonly notified: (userId: string, releaseNoteId: string) => boolean = () => false) {}

    create(note: ReleaseNote): Promise<void> {
        return this.store(note);
    }

    save(note: ReleaseNote): Promise<void> {
        return this.notes.get(note.id) ? this.store(note) : Promise.resolve();
    }

    findById(id: string): Promise<ReleaseNote | null> {
        return Promise.resolve(this.notes.get(id.toLowerCase()) ?? null);
    }

    findByIdForUpdate(id: string): Promise<ReleaseNote | null> {
        return this.findById(id);
    }

    findByDate(date: CivilDate): Promise<ReleaseNote | null> {
        return Promise.resolve(this.holderOf(date) ?? null);
    }

    delete(id: string): Promise<void> {
        this.notes.remove(id.toLowerCase());
        return Promise.resolve();
    }

    search(query: ReleaseNoteSearchQuery): Promise<Page<ReleaseNote>> {
        const sign = query.order === "asc" ? 1 : -1;
        const matching = this.notes
            .values()
            .filter((note) => query.status === undefined || note.status === query.status)
            .sort((a, b) => sign * byDate(a, b));
        return Promise.resolve(paginate(matching, query));
    }

    findPending(query: { after: Date; limit: number }): Promise<PendingReleaseNotes> {
        const pending = this.announcedAfter(query.after).sort((a, b) => byDate(b, a));
        const times = pending.map((note) => note.firstPublishedAt?.getTime() ?? 0);
        const through = times.length === 0 ? null : new Date(Math.max(...times));
        return Promise.resolve({ notes: pending.slice(0, query.limit), through });
    }

    findUnnotified(userId: string, after: Date): Promise<ReleaseNote[]> {
        const missing = this.announcedAfter(after)
            .filter((note) => !this.notified(userId, note.id))
            .sort((a, b) => (a.firstPublishedAt?.getTime() ?? 0) - (b.firstPublishedAt?.getTime() ?? 0));
        return Promise.resolve(missing);
    }

    advanceSeen(userId: string, through: Date): Promise<void> {
        const id = userId.toLowerCase();
        const stored = this.seen.get(id);
        if (!stored || stored < through) this.seen.set(id, through);
        return Promise.resolve();
    }

    findSeen(userId: string): Promise<Date | null> {
        return Promise.resolve(this.seen.get(userId.toLowerCase()) ?? null);
    }

    deleteSeenByUser(userId: string): Promise<void> {
        this.seen.remove(userId.toLowerCase());
        return Promise.resolve();
    }

    snapshot(): void {
        this.notes.snapshot();
        this.seen.snapshot();
    }

    rollback(): void {
        this.notes.rollback();
        this.seen.rollback();
    }

    private announcedAfter(after: Date): ReleaseNote[] {
        return this.notes
            .values()
            .filter(
                (note) =>
                    note.status === ReleaseNoteStatus.PUBLISHED &&
                    note.announce &&
                    note.firstPublishedAt !== null &&
                    note.firstPublishedAt > after,
            );
    }

    private holderOf(date: CivilDate): ReleaseNote | undefined {
        const iso = civilToIso(date);
        return this.notes.values().find((note) => civilToIso(note.date) === iso);
    }

    private store(note: ReleaseNote): Promise<void> {
        const holder = this.holderOf(note.date);
        if (holder && holder.id !== note.id) {
            return Promise.reject(new UniqueConstraintViolationError("unique constraint violated"));
        }
        this.notes.set(note.id, note);
        return Promise.resolve();
    }
}
