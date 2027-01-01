import type { CivilDate } from "../civil-date.js";
import type { ReleaseNote } from "../entities/release-note.js";
import type { ReleaseNoteStatus } from "../enums.js";
import type { Page, PageQuery, SortDirection } from "./pagination.js";

export interface ReleaseNoteSearchQuery extends PageQuery {
    status?: ReleaseNoteStatus;
    order?: SortDirection;
}

export interface PendingReleaseNotes {
    notes: ReleaseNote[];
    through: Date | null;
}

export interface IReleaseNoteRepository {
    create(note: ReleaseNote): Promise<void>;
    findById(id: string): Promise<ReleaseNote | null>;
    findByIdForUpdate(id: string): Promise<ReleaseNote | null>;
    findByDate(date: CivilDate): Promise<ReleaseNote | null>;
    // Solo actualiza una novedad existente: nunca recrea una borrada.
    save(note: ReleaseNote): Promise<void>;
    delete(id: string): Promise<void>;
    search(query: ReleaseNoteSearchQuery): Promise<Page<ReleaseNote>>;
    // Publicadas con aviso posteriores a `after`; `through` cubre todas, no solo las `limit` devueltas.
    findPending(query: { after: Date; limit: number }): Promise<PendingReleaseNotes>;
    // Publicadas con aviso, posteriores a `after` y sin notificación de esa cuenta, de la más antigua a la más nueva.
    findUnnotified(userId: string, after: Date): Promise<ReleaseNote[]>;
    // Nunca retrocede la marca guardada.
    advanceSeen(userId: string, through: Date): Promise<void>;
    findSeen(userId: string): Promise<Date | null>;
    deleteSeenByUser(userId: string): Promise<void>;
}
