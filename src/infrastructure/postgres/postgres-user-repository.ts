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

    save(user: User): Promise<void> {
        return this.guard(async () => {
            await this.manager.getRepository(userSchema).upsert(toUserRow(user), ["id"]);
        });
    }

    list(query: UserListQuery): Promise<UserPage> {
        return this.guard(async () => {
            const direction = query.order === "asc" ? "ASC" : "DESC";
            const [rows, total] = await this.manager.getRepository(userSchema).findAndCount({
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
