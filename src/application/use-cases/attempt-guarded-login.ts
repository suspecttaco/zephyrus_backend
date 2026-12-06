import type { User } from "../../domain/entities/user.js";
import { InvalidCredentialsError } from "../../domain/errors.js";
import type { LoginThrottle } from "../login-throttle.js";
import type { LoginUser } from "./login-user.js";

export class AttemptGuardedLogin {
    constructor(
        private readonly loginUser: LoginUser,
        private readonly throttle: LoginThrottle,
    ) {}

    async execute(input: { email: string; password: string; ip: string }): Promise<User> {
        await this.throttle.assertAllowed(input.email, input.ip);
        try {
            const user = await this.loginUser.execute({ email: input.email, password: input.password });
            await this.throttle.reset(input.email, input.ip);
            return user;
        } catch (error) {
            if (error instanceof InvalidCredentialsError) await this.throttle.recordFailure(input.email, input.ip);
            throw error;
        }
    }
}
