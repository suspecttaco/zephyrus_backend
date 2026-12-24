import { randomUUID } from "node:crypto";
import { User } from "../../domain/entities/user.js";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import { EmailAlreadyRegisteredError, UniqueConstraintViolationError } from "../../domain/errors.js";
import type { UserRole } from "../../domain/enums.js";
import type { PasswordHasher } from "../password-hasher.js";
import type { RequestOrigin } from "../current-password-guard.js";
import type { VerificationSender } from "../verification-sender.js";

export class RegisterUser {
    constructor(
        private readonly userRepository: IUserRepository,
        private readonly passwordHasher: PasswordHasher,
        private readonly verification?: Pick<VerificationSender, "request">,
    ) {}

    async execute(input: {
        email: string;
        password: string;
        name: string;
        role?: UserRole;
        origin?: RequestOrigin;
    }): Promise<User> {
        const existing = await this.userRepository.findByEmail(input.email);
        if (existing) throw new EmailAlreadyRegisteredError("email already registered");

        const user = User.create({
            id: randomUUID(),
            email: input.email,
            passwordHash: await this.passwordHasher.hash(input.password),
            name: input.name,
            role: input.role,
        });
        try {
            await this.userRepository.save(user);
        } catch (error) {
            if (error instanceof UniqueConstraintViolationError) {
                throw new EmailAlreadyRegisteredError("email already registered");
            }
            throw error;
        }
        await this.verification?.request(user, input.origin?.ip ?? "unknown", input.origin?.ipAddress ?? null);
        return user;
    }
}
