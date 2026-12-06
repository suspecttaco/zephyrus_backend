import type { Request, Response } from "express";
import type { CreateGroupForUser } from "../../application/use-cases/groups/create-group-for-user.js";
import type { DeleteGroup } from "../../application/use-cases/groups/delete-group.js";
import type { GetGroup } from "../../application/use-cases/groups/get-group.js";
import type { ListGroups } from "../../application/use-cases/groups/list-groups.js";
import type { UpdateGroupDetails } from "../../application/use-cases/groups/update-group-details.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { createGroupSchema, groupListQuerySchema, updateGroupSchema } from "../schemas/group-schemas.js";
import { serializeGroup, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface GroupsControllerDependencies {
    listGroups: ListGroups;
    getGroup: GetGroup;
    createGroup: CreateGroupForUser;
    updateGroup: UpdateGroupDetails;
    deleteGroup: DeleteGroup;
}

export class GroupsController {
    constructor(private readonly deps: GroupsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(groupListQuerySchema, req.query);
        res.status(200).json(
            serializePage(await this.deps.listGroups.execute({ context, query }), query, serializeGroup),
        );
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const group = await this.deps.getGroup.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(200).json(serializeGroup(group));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createGroupSchema, req.body);
        res.status(201).json(serializeGroup(await this.deps.createGroup.execute({ context, ...body })));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const changes = parseBody(updateGroupSchema, req.body);
        const group = await this.deps.updateGroup.execute({ context, groupId: routeParams(idParams, req).id, changes });
        res.status(200).json(serializeGroup(group));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteGroup.execute({ context, groupId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
