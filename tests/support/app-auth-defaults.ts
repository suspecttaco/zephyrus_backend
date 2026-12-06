import type { IUserRepository } from "../../src/domain/repositories/user-repository.js";
import type { AuthDependencies } from "../../src/presentation/app.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { testJwtConfig } from "./auth-support.js";
import { fastPasswordHasher } from "./hasher-support.js";

export function defaultAuthDependencies(userRepository: IUserRepository): AuthDependencies {
    return {
        userRepository,
        passwordHasher: fastPasswordHasher(),
        tokenService: createJwtTokenService(testJwtConfig()),
    };
}
