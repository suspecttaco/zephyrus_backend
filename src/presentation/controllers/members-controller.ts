import type { Request, Response } from "express";
import type { AddMember } from "../../application/use-cases/members/add-member.js";
import type { ListMembers } from "../../application/use-cases/members/list-members.js";
import type { RemoveMember } from "../../application/use-cases/members/remove-member.js";
import type { UpdateMemberRole } from "../../application/use-cases/members/update-member-role.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { addMemberSchema, updateMemberSchema } from "../schemas/group-schemas.js";
import { serializeMember } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { groupMemberParams, idParams } from "../schemas/param-schemas.js";

export interface MembersControllerDependencies {
    listMembers: ListMembers;
    addMember: AddMember;
    updateMemberRole: UpdateMemberRole;
    removeMember: RemoveMember;
}

export class MembersController {
    constructor(private readonly deps: MembersControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const members = await this.deps.listMembers.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json({ data: members.map(serializeMember) });
    });

    add = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(addMemberSchema, req.body);
        const member = await this.deps.addMember.execute({
            context,
            groupId: routeParams(idParams, req).id,
            ip: requestOrigin(req).ip,
            ...body,
        });
        res.status(201).json(serializeMember(member));
    });

    updateRole = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const params = routeParams(groupMemberParams, req);
        const { role } = parseBody(updateMemberSchema, req.body);
        const member = await this.deps.updateMemberRole.execute({
            context,
            groupId: params.id,
            userId: params.usuarioId,
            role,
        });
        res.status(200).json(serializeMember(member));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const params = routeParams(groupMemberParams, req);
        await this.deps.removeMember.execute({
            context,
            groupId: params.id,
            userId: params.usuarioId,
        });
        res.status(204).end();
    });
}
