import { civilToIso, type CivilDate } from "../../domain/civil-date.js";
import type { ReleaseNote } from "../../domain/entities/release-note.js";
import { ReleaseNoteStatus } from "../../domain/enums.js";
import type { Page } from "../../domain/repositories/pagination.js";
import type {
    IReleaseNoteRepository,
    PendingReleaseNotes,
    ReleaseNoteSearchQuery,
} from "../../domain/repositories/release-note-repository.js";
import { applyOrder, pageWithTotal } from "./pagination.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toReleaseNote, toReleaseNoteRow } from "./row-mappers.js";
import { releaseNoteSchema, releaseNoteSeenSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

export class PostgresReleaseNoteRepository extends PostgresRepository implements IReleaseNoteRepository {
    create(note: ReleaseNote): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(releaseNoteSchema).insert(toReleaseNoteRow(note));
        });
    }

    findById(id: string): Promise<ReleaseNote | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(releaseNoteSchema)
                .findOne({ where: { id: id.toLowerCase() } });
            return row ? toReleaseNote(row) : null;
        });
    }

    findByIdForUpdate(id: string): Promise<ReleaseNote | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(releaseNoteSchema)
                .createQueryBuilder("n")
                .where("n.id = :id", { id: id.toLowerCase() })
                .setLock("pessimistic_write")
                .getOne();
            return row ? toReleaseNote(row) : null;
        });
    }

    findByDate(date: CivilDate): Promise<ReleaseNote | null> {
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(releaseNoteSchema)
                .findOne({ where: { fecha: civilToIso(date) } });
            return row ? toReleaseNote(row) : null;
        });
    }

    save(note: ReleaseNote): Promise<void> {
        return this.guard(async () => {
            const { id, ...changes } = toReleaseNoteRow(note);
            await this.manager.getRepository(releaseNoteSchema).update({ id }, changes);
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(releaseNoteSchema).delete({ id: id.toLowerCase() });
        });
    }

    search(query: ReleaseNoteSearchQuery): Promise<Page<ReleaseNote>> {
        return this.guard(async () => {
            const builder = this.manager.getRepository(releaseNoteSchema).createQueryBuilder("n");
            if (query.status !== undefined) builder.andWhere("n.estado = :status", { status: query.status });
            applyOrder(builder, "n.fecha", "n.id", query.order ?? "desc");
            return pageWithTotal(builder, query, toReleaseNote);
        });
    }

    findPending(query: { after: Date; limit: number }): Promise<PendingReleaseNotes> {
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(releaseNoteSchema)
                .createQueryBuilder("n")
                .where("n.estado = :status AND n.avisar AND n.primera_publicacion_at > :after", {
                    status: ReleaseNoteStatus.PUBLISHED,
                    after: query.after,
                });
            const latest = await builder
                .clone()
                .select("MAX(n.primera_publicacion_at)", "through")
                .getRawOne<{ through: Date | null }>();
            const rows = await builder.orderBy("n.fecha", "DESC").limit(query.limit).getMany();
            return { notes: rows.map(toReleaseNote), through: latest?.through ?? null };
        });
    }

    findUnnotified(userId: string, after: Date): Promise<ReleaseNote[]> {
        if (!isUuid(userId)) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(releaseNoteSchema)
                .createQueryBuilder("n")
                .where("n.estado = :status AND n.avisar AND n.primera_publicacion_at > :after", {
                    status: ReleaseNoteStatus.PUBLISHED,
                    after,
                })
                .andWhere(
                    `NOT EXISTS (SELECT 1 FROM "notificaciones" x WHERE x."usuario_id" = :userId AND x."novedad_id" = n."id")`,
                    { userId: userId.toLowerCase() },
                )
                .orderBy("n.primera_publicacion_at", "ASC")
                .getMany();
            return rows.map(toReleaseNote);
        });
    }

    advanceSeen(userId: string, through: Date): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.query(
                `INSERT INTO "novedades_vistas" AS v ("usuario_id", "vista_hasta") VALUES ($1, $2)
                 ON CONFLICT ("usuario_id")
                 DO UPDATE SET "vista_hasta" = GREATEST(v."vista_hasta", EXCLUDED."vista_hasta")`,
                [userId.toLowerCase(), through],
            );
        });
    }

    findSeen(userId: string): Promise<Date | null> {
        if (!isUuid(userId)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(releaseNoteSeenSchema)
                .findOne({ where: { usuario_id: userId.toLowerCase() } });
            return row?.vista_hasta ?? null;
        });
    }

    deleteSeenByUser(userId: string): Promise<void> {
        if (!isUuid(userId)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(releaseNoteSeenSchema).delete({ usuario_id: userId.toLowerCase() });
        });
    }
}
