import type { Request, Response } from "express";
import type { AcceptInvitation } from "../../application/use-cases/invitations/accept-invitation.js";
import type { CreateInvitation } from "../../application/use-cases/invitations/create-invitation.js";
import type { ListInvitations } from "../../application/use-cases/invitations/list-invitations.js";
import type { PreviewInvitation } from "../../application/use-cases/invitations/preview-invitation.js";
import type { RevokeInvitation } from "../../application/use-cases/invitations/revoke-invitation.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { createInvitationSchema, invitationCodeSchema } from "../schemas/invitation-schemas.js";
import { groupInvitationParams, idParams } from "../schemas/param-schemas.js";
import {
    serializeGroup,
    serializeInvitation,
    serializeInvitationPreview,
    serializeNewInvitation,
} from "../serializers.js";

export interface InvitationsControllerDependencies {
    createInvitation: CreateInvitation;
    listInvitations: ListInvitations;
    revokeInvitation: RevokeInvitation;
    previewInvitation: PreviewInvitation;
    acceptInvitation: AcceptInvitation;
}

export class InvitationsController {
    constructor(private readonly deps: InvitationsControllerDependencies) {}

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { role } = parseBody(createInvitationSchema, req.body ?? {});
        const created = await this.deps.createInvitation.execute({
            context,
            groupId: routeParams(idParams, req).id,
            role,
        });
        res.status(201).json(serializeNewInvitation(created.invitation, created.code));
    });

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const invitations = await this.deps.listInvitations.execute({
            context,
            groupId: routeParams(idParams, req).id,
        });
        res.status(200).json({ data: invitations.map(serializeInvitation) });
    });

    revoke = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const params = routeParams(groupInvitationParams, req);
        await this.deps.revokeInvitation.execute({
            context,
            groupId: params.id,
            invitationId: params.invitationId,
        });
        res.status(204).end();
    });

    preview = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { code } = parseBody(invitationCodeSchema, req.body);
        const preview = await this.deps.previewInvitation.execute({ context, code, ip: requestOrigin(req).ip });
        res.status(200).json(serializeInvitationPreview(preview));
    });

    accept = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { code } = parseBody(invitationCodeSchema, req.body);
        const group = await this.deps.acceptInvitation.execute({ context, code, ip: requestOrigin(req).ip });
        res.status(200).json(serializeGroup(group));
    });
}
