import { GroupRole, UserRole } from "./enums.js";

export const USER_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
    [UserRole.HOUSEHOLD_ADMIN]: "Administrador de Hogar",
    [UserRole.MEMBER]: "Miembro / Roomie",
    [UserRole.READER]: "Lector",
};

export function groupRoleToUserRole(role: GroupRole): UserRole {
    switch (role) {
        case GroupRole.GROUP_ADMIN:
            return UserRole.HOUSEHOLD_ADMIN;
        case GroupRole.MEMBER:
            return UserRole.MEMBER;
        case GroupRole.READER:
            return UserRole.READER;
    }
}
