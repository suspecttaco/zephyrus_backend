import { GroupRole, UserRole } from "./enums.js";

export const USER_ROLE_LABELS: Readonly<Record<UserRole, string>> = {
    [UserRole.SYSTEM_ADMIN]: "Administrador del sistema",
    [UserRole.MEMBER]: "Miembro / Roomie",
    [UserRole.READER]: "Lector",
};

export const GROUP_ROLE_LABELS: Readonly<Record<GroupRole, string>> = {
    [GroupRole.GROUP_ADMIN]: "Administrador del hogar",
    [GroupRole.MEMBER]: "Miembro / Roomie",
    [GroupRole.READER]: "Lector",
};
