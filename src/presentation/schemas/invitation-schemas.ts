import { z } from "zod";
import { INVITATION_ROLES } from "../../domain/entities/household-invitation.js";

export const createInvitationSchema = z.strictObject({ role: z.enum(INVITATION_ROLES).optional() });

// Solo acota el tamaño: un texto que no sea un código responde como cualquier código no utilizable.
export const invitationCodeSchema = z.strictObject({ code: z.string().max(40) });
