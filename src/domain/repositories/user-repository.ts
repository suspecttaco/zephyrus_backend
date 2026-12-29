import type { User } from "../entities/user.js";
import type { UserRole } from "../enums.js";

export type UserSortField = "createdAt" | "email" | "name";

export interface UserListQuery {
    page: number;
    limit: number;
    sortBy: UserSortField;
    order: "asc" | "desc";
}

export interface UserPage {
    items: User[];
    total: number;
}

export interface ActiveUserBatchQuery {
    afterId: string | null;
    limit: number;
}

export interface IUserRepository {
    findById(id: string): Promise<User | null>;
    findByEmail(email: string): Promise<User | null>;
    findByGoogleSubject(subject: string): Promise<User | null>;
    // Los ids sin usuario se omiten; el orden no está garantizado.
    findByIds(ids: readonly string[]): Promise<User[]>;
    save(user: User): Promise<void>;
    // Ids de cuentas no eliminadas, en orden ascendente, a partir de `afterId` (excluido).
    findActiveIds(query: ActiveUserBatchQuery): Promise<string[]>;
    // Bloquea la fila hasta cerrar la unidad de trabajo: evita que dos escrituras de la fila completa se pisen.
    findByIdForUpdate(id: string): Promise<User | null>;
    // Serializa los conteos de tope sin frenar las filas ajenas que solo referencian al usuario.
    findByIdForQuota(id: string): Promise<User | null>;
    // Solo escribe si el hash sigue siendo el esperado: un rehash no puede deshacer un cambio de contraseña.
    updatePasswordHash(userId: string, expectedHash: string, newHash: string): Promise<boolean>;
    list(query: UserListQuery): Promise<UserPage>;
    lockIdsByRole(role: UserRole): Promise<string[]>;
    delete(id: string): Promise<void>;
}
