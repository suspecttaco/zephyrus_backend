import type { Request, Response } from "express";
import type { ChangeUserRole } from "../../application/use-cases/change-user-role.js";
import type { CreateUser } from "../../application/use-cases/users/create-user.js";
import type { DeleteUser } from "../../application/use-cases/users/delete-user.js";
import type { UpdateUser } from "../../application/use-cases/users/update-user.js";
import type { GetUser } from "../../application/use-cases/get-user.js";
import type { ListUsers } from "../../application/use-cases/list-users.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { requestOrigin } from "../client-origin.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { changeUserRoleSchema, userListQuerySchema } from "../schemas/user-schemas.js";
import { createUserSchema, updateUserSchema } from "../schemas/user-crud-schemas.js";
import { logSecurityEvent } from "../security-log.js";
import { serializeUser, serializeUserPage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface UsersControllerDependencies {
    listUsers: ListUsers;
    getUser: GetUser;
    changeUserRole: ChangeUserRole;
    createUser: CreateUser;
    updateUser: UpdateUser;
    deleteUser: DeleteUser;
}

export class UsersController {
    constructor(private readonly deps: UsersControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const query = parseSearchQuery(userListQuerySchema, req.query);
        const page = await this.deps.listUsers.execute({ context, query });
        res.status(200).json(serializeUserPage(page, query));
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const user = await this.deps.getUser.execute({ context, userId: routeParams(idParams, req).id });
        res.status(200).json(serializeUser(user));
    });

    changeRole = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { role } = parseBody(changeUserRoleSchema, req.body);
        const result = await this.deps.changeUserRole.execute({ context, userId: routeParams(idParams, req).id, role });
        if (result.changed) {
            logSecurityEvent({
                event: "role_changed",
                actorId: context.ownerUserId,
                targetId: result.user.id,
                previousRole: result.previousRole,
                newRole: result.user.role,
            });
        }
        res.status(200).json(serializeUser(result.user));
    });

    create = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const body = parseBody(createUserSchema, req.body);
        const user = await this.deps.createUser.execute({ context, ...body, origin: requestOrigin(req) });
        res.status(201).json(serializeUser(user));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { currentPassword, code, ...changes } = parseBody(updateUserSchema, req.body);
        const user = await this.deps.updateUser.execute({
            context,
            userId: routeParams(idParams, req).id,
            changes,
            currentPassword,
            code,
            origin: requestOrigin(req),
        });
        res.status(200).json(serializeUser(user));
    });

    remove = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        await this.deps.deleteUser.execute({ context, userId: routeParams(idParams, req).id });
        res.status(204).end();
    });
}
