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

export interface IUserRepository {
    findById(id: string): Promise<User | null>;
    findByEmail(email: string): Promise<User | null>;
    save(user: User): Promise<void>;
    list(query: UserListQuery): Promise<UserPage>;
    lockIdsByRole(role: UserRole): Promise<string[]>;
    delete(id: string): Promise<void>;
}
