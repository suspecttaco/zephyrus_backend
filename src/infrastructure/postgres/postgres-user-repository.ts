import { In, IsNull } from "typeorm";
import type { User } from "../../domain/entities/user.js";
import type { UserRole } from "../../domain/enums.js";
import type {
    IUserRepository,
    UserListQuery,
    UserPage,
    UserSortField,
} from "../../domain/repositories/user-repository.js";
import { PostgresRepository } from "./postgres-repository.js";
import { toUser, toUserRow } from "./row-mappers.js";
import { userSchema } from "./schemas/index.js";
import { isUuid } from "./uuid.js";

const SORT_COLUMNS: Readonly<Record<UserSortField, "created_at" | "email" | "name">> = {
    createdAt: "created_at",
    email: "email",
    name: "name",
};

export class PostgresUserRepository extends PostgresRepository implements IUserRepository {
    findById(id: string): Promise<User | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager.getRepository(userSchema).findOne({ where: { id } });
            return row ? toUser(row) : null;
        });
    }

    findByEmail(email: string): Promise<User | null> {
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(userSchema)
                .findOne({ where: { email: email.trim().toLowerCase() } });
            return row ? toUser(row) : null;
        });
    }

    findByGoogleSubject(subject: string): Promise<User | null> {
        return this.guard(async () => {
            const row = await this.manager.getRepository(userSchema).findOne({ where: { google_subject: subject } });
            return row ? toUser(row) : null;
        });
    }

    findActiveIds({ afterId, limit }: { afterId: string | null; limit: number }): Promise<string[]> {
        return this.guard(async () => {
            const builder = this.manager
                .getRepository(userSchema)
                .createQueryBuilder("u")
                .select("u.id", "id")
                .where("u.deleted_at IS NULL");
            if (afterId !== null) builder.andWhere("u.id > :afterId", { afterId });
            const rows = await builder.orderBy("u.id", "ASC").limit(limit).getRawMany<{ id: string }>();
            return rows.map((row) => row.id);
        });
    }

    findByIds(ids: readonly string[]): Promise<User[]> {
        const wellFormed = ids.filter(isUuid);
        if (wellFormed.length === 0) return Promise.resolve([]);
        return this.guard(async () => {
            const rows = await this.manager.getRepository(userSchema).findBy({ id: In(wellFormed) });
            return rows.map(toUser);
        });
    }

    findByIdForUpdate(id: string): Promise<User | null> {
        return this.findLocked(id, "pessimistic_write");
    }

    // Candado propio y la fila solo en modo compartido: guardar una cuenta, una sesión o un miembro lee la fila del
    // usuario con FOR SHARE (disparador de cuenta viva) y cualquier bloqueo exclusivo de la fila se interbloquearía.
    findByIdForQuota(id: string): Promise<User | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            await this.manager.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
                `topes:${id.toLowerCase()}`,
            ]);
            return this.findLocked(id, "pessimistic_read");
        });
    }

    private findLocked(id: string, mode: "pessimistic_write" | "pessimistic_read"): Promise<User | null> {
        if (!isUuid(id)) return Promise.resolve(null);
        return this.guard(async () => {
            const row = await this.manager
                .getRepository(userSchema)
                .createQueryBuilder("u")
                .setLock(mode)
                .where("u.id = :id", { id })
                .getOne();
            return row ? toUser(row) : null;
        });
    }

    updatePasswordHash(userId: string, expectedHash: string, newHash: string): Promise<boolean> {
        if (!isUuid(userId)) return Promise.resolve(false);
        return this.guard(async () => {
            const result = await this.manager
                .getRepository(userSchema)
                .update({ id: userId, password_hash: expectedHash }, { password_hash: newHash });
            return (result.affected ?? 0) > 0;
        });
    }

    save(user: User): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(userSchema).upsert(toUserRow(user), ["id"]);
        });
    }

    list(query: UserListQuery): Promise<UserPage> {
        return this.guard(async () => {
            const direction = query.order === "asc" ? "ASC" : "DESC";
            const [rows, total] = await this.manager.getRepository(userSchema).findAndCount({
                where: { deleted_at: IsNull() },
                order: { [SORT_COLUMNS[query.sortBy]]: direction, id: "ASC" },
                skip: (query.page - 1) * query.limit,
                take: query.limit,
            });
            return { items: rows.map(toUser), total };
        });
    }

    delete(id: string): Promise<void> {
        if (!isUuid(id)) return Promise.resolve();
        return this.guard(async () => {
            await this.manager.getRepository(userSchema).delete({ id });
        });
    }

    // Ordenar por id fija un único orden de bloqueo (sin interbloqueos entre dos cambios de rol) y, en READ COMMITTED,
    // quien espera relee el predicado al recibir el bloqueo y ya no ve filas degradadas por la otra transacción.
    lockIdsByRole(role: UserRole): Promise<string[]> {
        return this.guard(async () => {
            const rows = await this.manager
                .getRepository(userSchema)
                .createQueryBuilder("u")
                .select("u.id", "id")
                .where("u.role = :role", { role })
                .orderBy("u.id", "ASC")
                .setLock("pessimistic_write")
                .getRawMany<{ id: string }>();
            return rows.map((row) => row.id);
        });
    }
}
