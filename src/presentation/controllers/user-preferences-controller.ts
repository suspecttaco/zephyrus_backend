import type { Request, Response } from "express";
import type { GetUserPreferences } from "../../application/use-cases/preferences/get-user-preferences.js";
import type { ListCurrencies } from "../../application/use-cases/preferences/list-currencies.js";
import type { ListLocales } from "../../application/use-cases/preferences/list-locales.js";
import type { ListTimeZones } from "../../application/use-cases/preferences/list-time-zones.js";
import type { UpdateUserPreferences } from "../../application/use-cases/preferences/update-user-preferences.js";
import { getAuthenticatedContext } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { routeParams } from "../route-params.js";
import { idParams } from "../schemas/param-schemas.js";
import { updateUserPreferencesSchema } from "../schemas/user-preferences-schemas.js";
import { serializeCurrency, serializeLocale, serializeTimeZone, serializeUserPreferences } from "../serializers.js";

export interface UserPreferencesControllerDependencies {
    getUserPreferences: GetUserPreferences;
    updateUserPreferences: UpdateUserPreferences;
    listCurrencies: ListCurrencies;
    listLocales: ListLocales;
    listTimeZones: ListTimeZones;
}

export class UserPreferencesController {
    constructor(private readonly deps: UserPreferencesControllerDependencies) {}

    get = asyncHandler(async (req: Request, res: Response) => {
        const preferences = await this.deps.getUserPreferences.execute({
            context: getAuthenticatedContext(req),
            userId: routeParams(idParams, req).id,
        });
        res.status(200).json(serializeUserPreferences(preferences));
    });

    update = asyncHandler(async (req: Request, res: Response) => {
        const changes = parseBody(updateUserPreferencesSchema, req.body);
        const preferences = await this.deps.updateUserPreferences.execute({
            context: getAuthenticatedContext(req),
            userId: routeParams(idParams, req).id,
            changes,
        });
        res.status(200).json(serializeUserPreferences(preferences));
    });

    listCurrencies = asyncHandler((req: Request, res: Response) => {
        const currencies = this.deps.listCurrencies.execute({ context: getAuthenticatedContext(req) });
        res.status(200).json({ data: currencies.map(serializeCurrency) });
        return Promise.resolve();
    });

    listLocales = asyncHandler((req: Request, res: Response) => {
        const locales = this.deps.listLocales.execute({ context: getAuthenticatedContext(req) });
        res.status(200).json({ data: locales.map(serializeLocale) });
        return Promise.resolve();
    });

    listTimeZones = asyncHandler((req: Request, res: Response) => {
        const zones = this.deps.listTimeZones.execute({ context: getAuthenticatedContext(req) });
        res.status(200).json({ data: zones.map(serializeTimeZone) });
        return Promise.resolve();
    });
}
