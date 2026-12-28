import type { AccountEmailKind } from "../../application/account-email.js";
import type { MailMessage } from "../../application/mailer.js";
import type { ComposeSupportEmail, SupportEmailKind } from "../../application/support-email.js";
import type { ComposeAccountEmail } from "../../application/use-cases/account-recovery/send-account-email.js";

interface Template {
    subject: string;
    intro: string;
    action?: string;
    codeLabel?: string;
    closing: string;
}

// Ningún texto escrito por el usuario entra en un correo: así no sirve para mandar contenido ajeno.
const TEMPLATES: Readonly<Record<AccountEmailKind, Template>> = {
    verify_email: {
        subject: "Confirma tu correo en Zaldeo",
        intro: "Confirma que este correo es tuyo para terminar de proteger tu cuenta.",
        action: "Confirmar correo",
        closing: "El enlace vale 24 horas. Si no creaste esta cuenta, ignora este mensaje.",
    },
    reset_password: {
        subject: "Restablece tu contraseña de Zaldeo",
        intro: "Recibimos una solicitud para restablecer la contraseña de tu cuenta.",
        action: "Elegir contraseña nueva",
        closing: "El enlace vale 30 minutos y solo sirve una vez. Si no lo pediste, ignora este mensaje.",
    },
    password_changed: {
        subject: "Tu contraseña de Zaldeo cambió",
        intro: "La contraseña de tu cuenta se acaba de cambiar y se cerraron las demás sesiones.",
        closing: "Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    google_linked: {
        subject: "Vinculaste Google a tu cuenta de Zaldeo",
        intro: "Desde ahora se puede entrar a tu cuenta con una cuenta de Google.",
        closing: "Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    google_unlinked: {
        subject: "Google se desvinculó de tu cuenta de Zaldeo",
        intro: "La cuenta de Google vinculada a tu cuenta ya no sirve para entrar.",
        closing: "Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    change_password_code: {
        subject: "Tu código para cambiar la contraseña de Zaldeo",
        intro: "Usa este código para confirmar el cambio de contraseña de tu cuenta.",
        codeLabel: "Código",
        closing:
            "El código vale 10 minutos y solo sirve una vez; si pediste varios, usa el más reciente. Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    change_email_code: {
        subject: "Tu código para cambiar el correo de Zaldeo",
        intro: "Usa este código para confirmar el cambio de correo de tu cuenta.",
        codeLabel: "Código",
        closing:
            "El código vale 10 minutos y solo sirve una vez; si pediste varios, usa el más reciente. Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    delete_account_code: {
        subject: "Tu código para eliminar tu cuenta de Zaldeo",
        intro: "Usa este código para confirmar que quieres eliminar tu cuenta. El borrado no se puede deshacer.",
        codeLabel: "Código",
        closing:
            "El código vale 10 minutos y solo sirve una vez; si pediste varios, usa el más reciente. Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    account_deleted: {
        subject: "Tu cuenta de Zaldeo se eliminó",
        intro: "La cuenta que usaba este correo se eliminó y sus datos privados se borraron.",
        closing: "No se puede recuperar. Si no fuiste tú, contacta a quien administra el servicio.",
    },
    email_changed: {
        subject: "El correo de tu cuenta de Zaldeo cambió",
        intro: "La cuenta que usaba este correo ahora usa otra dirección.",
        closing: "Si no fuiste tú, contacta a soporte.",
    },
};

function compose(
    { subject, intro, action, codeLabel, closing }: Template,
    link: string | null,
    code: string | null,
): Omit<MailMessage, "to"> {
    const target = action && link ? { action, link: escapeHtml(link), raw: link } : null;
    const shown = codeLabel && code ? { label: codeLabel, code: escapeHtml(code) } : null;
    const text = [
        intro,
        ...(target ? [`${target.action}: ${target.raw}`] : []),
        ...(shown ? [`${shown.label}: ${shown.code}`] : []),
        closing,
    ].join("\n\n");
    const button = target ? `<p><a href="${target.link}">${target.action}</a></p>` : "";
    const digits = shown ? `<p>${shown.label}: <strong>${shown.code}</strong></p>` : "";
    const html = `<!doctype html><html lang="es"><body><p>${escapeHtml(intro)}</p>${button}${digits}<p>${escapeHtml(closing)}</p></body></html>`;
    return { subject, text, html };
}

export const composeAccountEmail: ComposeAccountEmail = (kind, { link, code }) => compose(TEMPLATES[kind], link, code);

const SUPPORT_TEMPLATES: Readonly<Record<SupportEmailKind, (maskedEmail: string | null) => Template>> = {
    support_password_link: () => ({
        subject: "Soporte de Zaldeo: pon tu contraseña",
        intro: "Soporte te envió este enlace para que pongas la contraseña de tu cuenta.",
        action: "Elegir contraseña",
        closing: "El enlace vale 30 minutos y solo sirve una vez. Si no pediste ayuda, ignora este mensaje.",
    }),
    support_confirm_email: () => ({
        subject: "Soporte de Zaldeo: confirma tu correo nuevo",
        intro: "Soporte inició un cambio para que tu cuenta use este correo. Confírmalo si lo pediste.",
        action: "Confirmar correo nuevo",
        closing: "El enlace vale 48 horas. Si no pediste este cambio, ignora este mensaje.",
    }),
    support_email_notice: (maskedEmail) => ({
        subject: "Soporte de Zaldeo: tu correo va a cambiar",
        intro: `Soporte inició un cambio para que tu cuenta use el correo ${maskedEmail ?? ""}. Se aplicará dentro de 24 horas.`,
        action: "Cancelar el cambio",
        closing: "Si no lo pediste, cancélalo con el enlace o desde tu perfil antes de que pasen las 24 horas.",
    }),
    support_email_applied: () => ({
        subject: "Tu cuenta de Zaldeo ya usa este correo",
        intro: "El cambio de correo se aplicó, se cerraron todas las sesiones y la contraseña anterior dejó de servir.",
        action: "Poner contraseña",
        closing:
            "El enlace vale 30 minutos. Si caduca, usa «olvidé mi contraseña» con este correo desde la pantalla de acceso.",
    }),
    support_email_changed: () => TEMPLATES.email_changed,
};

export const composeSupportEmail: ComposeSupportEmail = (kind, { link, maskedEmail }) =>
    compose(SUPPORT_TEMPLATES[kind](maskedEmail), link, null);

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}
