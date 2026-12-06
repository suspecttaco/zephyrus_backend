import type { Request, Response } from "express";
import type { CountUnreadNotifications } from "../../application/use-cases/notifications/count-unread-notifications.js";
import type { GetNotification } from "../../application/use-cases/notifications/get-notification.js";
import type { ListNotifications } from "../../application/use-cases/notifications/list-notifications.js";
import type { MarkAllNotificationsRead } from "../../application/use-cases/notifications/mark-all-notifications-read.js";
import type { MarkNotificationRead } from "../../application/use-cases/notifications/mark-notification-read.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody, parseSearchQuery } from "../request-validation.js";
import { notificationListQuerySchema, notificationMarkSchema } from "../schemas/notification-schemas.js";
import { serializeNotification, serializePage } from "../serializers.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";

export interface NotificationsControllerDependencies {
    listNotifications: ListNotifications;
    countUnreadNotifications: CountUnreadNotifications;
    getNotification: GetNotification;
    markNotificationRead: MarkNotificationRead;
    markAllNotificationsRead: MarkAllNotificationsRead;
}

export class NotificationsController {
    constructor(private readonly deps: NotificationsControllerDependencies) {}

    list = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const { page, limit, leida, tipo } = parseSearchQuery(notificationListQuerySchema, req.query);
        const result = await this.deps.listNotifications.execute({
            context,
            read: leida,
            type: tipo,
            query: { page, limit },
        });
        res.status(200).json(serializePage(result, { page, limit }, serializeNotification));
    });

    unreadCount = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        res.status(200).json({ unreadCount: await this.deps.countUnreadNotifications.execute({ context }) });
    });

    get = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        const notification = await this.deps.getNotification.execute({
            context,
            notificationId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeNotification(notification));
    });

    markRead = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(notificationMarkSchema, req.body ?? {});
        const notification = await this.deps.markNotificationRead.execute({
            context,
            notificationId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeNotification(notification));
    });

    markAllRead = asyncHandler(async (req: Request, res: Response) => {
        const context = getAuthenticatedContext(req);
        parseBody(notificationMarkSchema, req.body ?? {});
        res.status(200).json({ updated: await this.deps.markAllNotificationsRead.execute({ context }) });
    });
}
