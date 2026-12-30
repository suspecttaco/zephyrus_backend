import { z } from "zod";
import { normalizeId } from "../../domain/identifiers.js";

// No valida el formato: un id mal formado debe seguir siendo un recurso inexistente (404 uniforme),
// no un 400/422 que distinga "no existe" de "no es tuyo".
const idParam = z.string().min(1).max(128).transform(normalizeId);

export const idParams = z.strictObject({ id: idParam });
export const accountParams = z.strictObject({ accountId: idParam });
export const accountMovementParams = z.strictObject({ accountId: idParam, movementId: idParam });
export const groupMemberParams = z.strictObject({ id: idParam, usuarioId: idParam });
export const groupInvitationParams = z.strictObject({ id: idParam, invitationId: idParam });
export const shoppingItemParams = z.strictObject({ id: idParam, itemId: idParam });

export const categoryParams = z.strictObject({ categoryId: idParam });
export const scopedCategoryParams = z.strictObject({ id: idParam, categoryId: idParam });

export type CategoryParams = z.infer<typeof categoryParams>;
export type ScopedCategoryParams = z.infer<typeof scopedCategoryParams>;
export type IdParams = z.infer<typeof idParams>;
export type AccountParams = z.infer<typeof accountParams>;
export type AccountMovementParams = z.infer<typeof accountMovementParams>;
export type GroupMemberParams = z.infer<typeof groupMemberParams>;
export type GroupInvitationParams = z.infer<typeof groupInvitationParams>;
export type ShoppingItemParams = z.infer<typeof shoppingItemParams>;
