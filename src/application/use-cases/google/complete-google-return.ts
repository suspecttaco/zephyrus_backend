import type { GoogleReturn, GoogleReturnReader } from "../../google-return.js";
import { log } from "../../logging/logger.js";
import type { GoogleLinkResult, LinkGoogle } from "./link-google.js";
import type { GoogleSignInOutcome, SignInWithGoogle } from "./sign-in-with-google.js";

export type GoogleReturnOutcome =
    { intent: "login"; outcome: GoogleSignInOutcome } | { intent: "link"; result: GoogleLinkResult };

export class CompleteGoogleReturn {
    constructor(
        private readonly reader: GoogleReturnReader,
        private readonly signIn: SignInWithGoogle,
        private readonly link: LinkGoogle,
    ) {}

    async execute(input: GoogleReturn): Promise<GoogleReturnOutcome> {
        const flow = this.reader.open(input);
        // Sin estado válido no se sabe si la petición es nuestra: ni se audita ni se llama a Google.
        if (!flow) return { intent: "login", outcome: { kind: "rejected", code: "sesion_expirada" } };
        if (flow.intent === "login") {
            return { intent: "login", outcome: await this.signIn.execute(await this.reader.read(flow, input), input) };
        }
        // Se atrapa aquí porque un fallo al vincular tiene que volver al perfil, no a la pantalla de acceso.
        try {
            return {
                intent: "link",
                result: await this.link.execute(flow, await this.reader.read(flow, input), input),
            };
        } catch (error) {
            log.warn("google_sign_in_failed", { error: error instanceof Error ? error.name : "UnknownError" });
            return { intent: "link", result: "google_fallo" };
        }
    }
}
