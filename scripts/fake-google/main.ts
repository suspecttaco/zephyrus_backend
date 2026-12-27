import { startFakeGoogle } from "./server.js";

const DEFAULT_PORT = 4599;

// Una variable vacía, como las deja un .env copiado del ejemplo, cuenta como ausente.
const optional = (name: string): string | undefined => (process.env[name] === "" ? undefined : process.env[name]);

const fake = await startFakeGoogle({
    port: Number(optional("GOOGLE_FAKE_PORT") ?? DEFAULT_PORT),
    clientId: optional("GOOGLE_AUTH_CLIENT_ID"),
    clientSecret: optional("GOOGLE_AUTH_CLIENT_SECRET"),
});
console.log(`fake Google listening; GOOGLE_AUTH_ISSUER_URL=${fake.issuer}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
        void fake.close();
    });
}
