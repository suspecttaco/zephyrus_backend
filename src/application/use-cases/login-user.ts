import { randomUUID } from "node:crypto";
import type { IUserRepository } from "../../domain/repositories/user-repository.js";
import type { User } from "../../domain/entities/user.js";
import { InvalidCredentialsError } from "../../domain/errors.js";
import type { PasswordHasher } from "../password-hasher.js";

export class LoginUser {
    private decoyHash: Promise<string> | undefined;

    constructor(
        private readonly userRepository: IUserRepository,
        private readonly passwordHasher: PasswordHasher,
    ) {}

    async execute(input: { email: string; password: string }): Promise<User> {
        const found = await this.userRepository.findByEmail(input.email);
        const user = found?.isDeleted() ? null : found;
        const stored = user?.passwordHash ?? (await this.decoy());
        const matches = await this.passwordHasher.verify(input.password, stored);
        if (!user) throw new InvalidCredentialsError("invalid credentials", "unknown_subject");
        const current = user.passwordHash;
        if (!matches || current === null) {
            throw new InvalidCredentialsError("invalid credentials", "bad_password", user.id);
        }

        if (this.passwordHasher.needsRehash(current)) return this.tryRehash(user, current, input.password);
        return user;
    }

    // Garantiza el mismo coste de verificación para correos inexistentes, aunque se inyecte otro hasher.
    private decoy(): Promise<string> {
        this.decoyHash ??= this.passwordHasher.hash(randomUUID()).catch((error: unknown) => {
            this.decoyHash = undefined;
            throw error;
        });
        return this.decoyHash;
    }

    // La credencial ya fue verificada: un fallo al reescribir no debe invalidar el inicio de sesión; se reintenta en el siguiente.
    private async tryRehash(user: User, current: string, password: string): Promise<User> {
        try {
            const hash = await this.passwordHasher.hash(password);
            const written = await this.userRepository.updatePasswordHash(user.id, current, hash);
            return written ? user.withPasswordHash(hash) : user;
        } catch {
            return user;
        }
    }
}
