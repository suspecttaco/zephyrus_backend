import { z } from "zod";
import { queryInteger } from "./query-schemas.js";

export const DASHBOARD_RECENT_DEFAULT = 10;
export const DASHBOARD_RECENT_MAX = 50;
export const DASHBOARD_UPCOMING_DEFAULT_DAYS = 30;
export const DASHBOARD_UPCOMING_MAX_DAYS = 90;

export const dashboardQuerySchema = z.strictObject({
    recentLimit: queryInteger({ min: 1, max: DASHBOARD_RECENT_MAX }).default(DASHBOARD_RECENT_DEFAULT),
    upcomingDays: queryInteger({ min: 1, max: DASHBOARD_UPCOMING_MAX_DAYS }).default(DASHBOARD_UPCOMING_DEFAULT_DAYS),
});
