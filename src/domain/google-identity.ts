// Google solo responde por un correo de sus propios dominios: el de otro proveedor pudo reasignarse después.
export function isGoogleAuthoritative(identity: { email: string; hostedDomain: string | null }): boolean {
    return identity.email.trim().toLowerCase().endsWith("@gmail.com") || Boolean(identity.hostedDomain?.trim());
}
