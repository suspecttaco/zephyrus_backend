import type { Request, Response } from "express";
import type { TokenService } from "../../application/token-service.js";
import type { AuditedLogin } from "../../application/audited-login.js";
import type { AuditedRegisterUser } from "../../application/audited-register-user.js";
import { normalizeIp } from "../authenticate.js";
import { asyncHandler } from "../http.js";
import { parseBody } from "../request-validation.js";
import { loginSchema, registerSchema } from "../schemas/auth-schemas.js";
import { serializeIssuedToken, serializeUser } from "../serializers.js";

export interface AuthControllerDependencies {
    registerUser: AuditedRegisterUser;
    loginUser: AuditedLogin;
    tokenService: TokenService;
}

export class AuthController {
    constructor(private readonly deps: AuthControllerDependencies) {}

    register = asyncHandler(async (req: Request, res: Response) => {
        const input = parseBody(registerSchema, req.body);
        const user = await this.deps.registerUser.execute({ ...input, ipAddress: normalizeIp(req.ip) });
        const token = await this.deps.tokenService.sign(user.id);
        res.status(201).json({ user: serializeUser(user), ...serializeIssuedToken(token) });
    });

    login = asyncHandler(async (req: Request, res: Response) => {
        const input = parseBody(loginSchema, req.body);
        const ip = (req.ip ?? "unknown").replace(/^::ffff:/, "");
        const user = await this.deps.loginUser.execute({ ...input, ip, ipAddress: normalizeIp(req.ip) });
        const token = await this.deps.tokenService.sign(user.id);
        res.status(200).json({ user: serializeUser(user), ...serializeIssuedToken(token) });
    });
}
