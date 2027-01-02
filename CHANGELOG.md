# Changelog

Todos los cambios relevantes de este proyecto se documentan en este archivo. El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y cada sección corresponde a una versión.

## [Sin publicar]

## [2.0.0] - 2027-01-01

### Agregado

- Recordatorios de pago dentro de la app (pago de tarjeta, cargo de mensualidad, pagos recurrentes y deudas), con anticipación y activación por tipo en las preferencias, y fecha de vencimiento de las deudas con `PATCH /api/v1/deudas-personales/{id}/vencimiento` y `/deudas-hogar/{id}/vencimiento`.
- Categorías propias, personales (`/api/v1/categorias`) y de cada hogar (`/api/v1/grupos/{id}/categorias`): crear, renombrar, quitar y restaurar, con un máximo de 15 activas; las compras a plazos admiten categoría.
- Reportes personales separados de los del hogar: `GET /api/v1/reportes/personal/balance` y `/reportes/personal/distribucion-gastos`.
- Cobro en bloque de las deudas de un contacto: `GET /api/v1/contactos/{id}/por-cobrar` da el total y lo exigible por cuenta de origen, y `POST /api/v1/contactos/{id}/cobros` cobra todas o las de una cuenta en una sola operación, con un cobro y un ingreso por deuda; si las deudas cambiaron desde la consulta responde `409 debts_changed` sin efectos.
- Novedades de la app: `GET /api/v1/novedades` (historial), `GET /api/v1/novedades/pendientes` y `PUT /api/v1/novedades/vista` para cualquier cuenta, y `GET`, `POST`, `PATCH` y `DELETE /api/v1/novedades/gestion` para que el administrador del sistema las redacte, publique o retire. Cada entrada es una fecha, sin número de versión; el historial publicado se carga sin aviso. Responde `409` (`date_taken`, `published`, `announce_locked`). Aplica dos migraciones.
- Aviso de novedades en las notificaciones: cada entrada con aviso llega como `RELEASE_NOTE` a las cuentas creadas antes de publicarla, aunque entren tarde y una sola vez. Se crea al consultar `GET /api/v1/notificaciones` o `/no-leidas`, se oculta mientras la entrada esté retirada (`404`) y se borra con el borrador. Aplica una migración reversible.
- Invitaciones a hogares: `POST`, `GET` y `DELETE /api/v1/grupohogares/{id}/invitaciones` para quien administra el hogar, y `POST /api/v1/invitaciones/consultar` y `/aceptar` para quien recibe el código. El código es de un solo uso, vence a los 7 días y del código solo se guarda su hash SHA-256; cada hogar admite 10 invitaciones vigentes. Variables `INVITATION_RATE_LIMIT_USER_HOUR` (20) e `INVITATION_RATE_LIMIT_IP_HOUR` (60), 0 desactiva. Aplica una migración.
- Limpieza automática de datos técnicos caducados (al arrancar y cada 6 horas): sesiones y códigos vencidos, claves de idempotencia de más de 30 días y cola muerta de más de 30 días. No borra datos de los usuarios ni filas de la bitácora. Comando `npm run data:purge` con `--dry-run` y variable `DATA_RETENTION_ENABLED`.
- Límites por usuario: topes por recurso (cuentas, hogares, miembros, compras a plazos, presupuestos, listas y artículos, préstamos e inversiones), un cupo de 500 escrituras por usuario cada 24 horas (`429 write_quota_exceeded`), un freno de registro por IP y un tope diario para las filas de seguridad de ruido. `GET /api/v1/limites` y `GET /api/v1/grupos/{id}/limites` informan del uso. Variables `USER_WRITE_QUOTA_PER_DAY`, `REGISTER_RATE_LIMIT_IP_HOUR` y `REGISTER_RATE_LIMIT_IP_DAY`.
- Soporte de cuentas para el administrador del sistema: `GET /api/v1/soporte/usuarios/{id}`, `POST .../enlace-contrasena`, `POST .../cambio-correo`, `GET` y `DELETE /api/v1/soporte/solicitudes`; la persona confirma o cancela con `POST /api/v1/auth/email-change/confirm` y `/cancel`, y consulta o cancela con `GET` y `DELETE /api/v1/auth/email-change`. El cambio de correo espera 24 horas tras avisar al correo anterior y cierra las sesiones. Requiere envío de correo y aplica una migración.
- Comentarios de usuarios: `POST /api/v1/comentarios` para cualquier rol, y `GET /api/v1/comentarios` y `PATCH /api/v1/comentarios/{id}` para que el administrador del sistema los lea y los marque como leídos o resueltos. Se guardan la pantalla, la versión, el navegador y el tamaño de la ventana (opcionales), nunca la IP, y se borran con la cuenta. Aplica una migración.
- Consola `npm run admin` para conceder el primer administrador del sistema y reparar hogares sin administrador.
- Acceso con Google: entrar y registrarse (`GET /api/v1/auth/providers`, `/auth/google/start` y `/auth/google/callback`), ver los métodos de acceso (`GET /api/v1/auth/methods`) y vincular o desvincular (`POST /api/v1/auth/google/link` y `/unlink`). Requiere `GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET` y `APP_PUBLIC_URL`, y aplica una migración. Las cuentas creadas con Google no tienen contraseña hasta que la crean.
- Edición de compras a plazos: `PATCH /api/v1/compras-plazos/{id}` cambia descripción, categoría, total y número de mensualidades, con ajuste opcional de las deudas ligadas (`debtAmounts`), y `POST /api/v1/compras-plazos/{id}/simular` muestra el resultado sin escribir. Los cargos ya hechos se reexpresan en su fecha, lo adelantado se conserva y se avisa si cambia un corte cerrado o pagado. Responde `409` (`advances_exceed_total`, `debts_exceed_total`, `amount_below_collected`, `credit_limit_exceeded`). Las compras aceptan `category` al registrarse. Reactivar una compra liquidada con la categoría archivada, por edición o por `PUT .../fecha-asiento`, responde `422 category_archived`. Aplica una migración reversible.
- Preferencia `palette` en `GET` y `PATCH /api/v1/usuarios/{id}/preferencias`, con los valores `BOSQUE` (por defecto), `MARINO`, `ARCILLA` y `CIRUELA`; `null` la restablece y un valor distinto responde `400 invalid_request`. Es solo de presentación y no requiere migración.

### Cambiado

- Las cuentas `READER` pueden abandonar un hogar; lo registrado se conserva.
- Las cuentas `READER` pueden marcar como leídas sus notificaciones: `PATCH /api/v1/notificaciones/{id}/leida` y `/leidas` ya no responden `403`.
- `amountInCents` de una notificación puede ser `null`, solo en `RELEASE_NOTE`.
- Cambio de compatibilidad: rebasar un tope que ya existía (contactos, pagos recurrentes, deudas y cobros) responde `409 limit_reached`, con `resource` y `limit` en `details`, en lugar de `409 conflict`.
- Cambio de compatibilidad: el rol global `HOUSEHOLD_ADMIN` pasa a llamarse `SYSTEM_ADMIN` («Administrador del sistema»), con una migración reversible. No se acepta el valor anterior. El rol dentro de un hogar (`GROUP_ADMIN`) no cambia.
- Cambio de compatibilidad: el administrador del sistema solo accede a los hogares de los que es miembro, con su rol en cada uno; `GET /api/v1/grupohogares`, `/eventos` y `/bitacora` quedan limitados en consecuencia y los recursos ajenos responden `403`.
- Cambio de compatibilidad: `PATCH /api/v1/usuarios/{id}` responde `403` si un administrador cambia el correo de otra cuenta.
- `PATCH /api/v1/usuarios/{id}/rol` responde `409` al pasar a `READER` al único administrador de un hogar.
- Salir de un hogar, quitar a un miembro, bajarle el rol de hogar y eliminar una cuenta responden `409` si el hogar quedaría sin ningún administrador activo (una cuenta `READER` no cuenta).
- Cambio de compatibilidad: omitir `currentPassword` en `POST /api/v1/auth/change-code`, `/auth/password` y la eliminación de la cuenta responde `422 current_password_required` en lugar de `400`, porque el campo es opcional para las cuentas sin contraseña.

### Eliminado

- Cambio de compatibilidad: `POST /api/v1/grupohogares/{id}/miembros` responde `405` (`Allow: GET, HEAD`) y desaparece el error `member_not_addable`; a un hogar se entra solo por invitación. El cliente web debe publicarse junto con esta versión.
- Cambio de compatibilidad: las rutas de la API quedan solo en español y se retiran las rutas en inglés, los alias y las rutas heredadas. Una ruta retirada responde `404 not_found` con token y `401` sin él; fuera de `/api/v1` responde `404`. No hay redirecciones.
- `POST /api/v1/compras-plazos/{id}/pagar`, obsoleta desde 1.3.0: la mensualidad se carga sola al abrir el ciclo.

| Antes                                                 | Ahora                                                     |
| ----------------------------------------------------- | --------------------------------------------------------- |
| `/api/v1/accounts`, `/api/v1/accounts/{id}`           | `/api/v1/cuentas`, `/api/v1/cuentas/{id}`                 |
| `/api/v1/accounts/{accountId}/movements`              | `/api/v1/cuentas/{accountId}/movimientos`                 |
| `/api/v1/accounts/{accountId}/movements/{movementId}` | `/api/v1/cuentas/{accountId}/movimientos/{movementId}`    |
| `/api/v1/notificaciones/unread-count`                 | `/api/v1/notificaciones/no-leidas`                        |
| `/api/v1/audit-logs`                                  | `/api/v1/bitacora`                                        |
| `/api/v1/categories`, `/api/v1/categories/{id}`       | `/api/v1/categoriagastos`, `/api/v1/categoriagastos/{id}` |
| `/api/v1/expenses`, `/api/v1/expenses/{id}`           | `/api/v1/gastos`, `/api/v1/gastos/{id}`                   |
| `/api/v1/expenses/split`                              | `/api/v1/gastos/repartir`                                 |
| `/api/v1/budgets`                                     | `/api/v1/presupuestos`                                    |
| `/api/v1/reports/export-csv`                          | `/api/v1/reportes/exportar/csv`                           |
| `/api/v1/installment-purchases/{id}/cancel`           | `/api/v1/compras-plazos/{id}/cancelar`                    |
| `/api/v1/liquidacionpagos` y sus subrutas             | `/api/v1/liquidaciones` y sus subrutas                    |
| `GET /api/health`                                     | `GET /api/v1/health`                                      |
| `GET /api/movements/export`                           | sin equivalente                                           |
| `POST /api/v1/compras-plazos/{id}/pagar`              | sin equivalente                                           |

## [1.3.1] - 2026-12-25

### Corregido

- Las búsquedas de categorías de gasto (`q` en `GET /api/v1/categoriagastos`, `GET /api/v1/categories` y el catálogo público `GET /api/v1/items`) y de contactos (`buscar` por nombre o correo en `GET /api/v1/contactos`) ignoran acentos además de mayúsculas: "alimentacion" encuentra "Alimentación" y "jose" encuentra "José". La ñ sigue siendo distinta de la n. Sin migración, sin cambios en lo guardado ni en las reglas de unicidad.

## [1.3.0] - 2026-12-25

### Añadido

- Fecha de asiento en compras a plazos (`postedDate`, de 30 días antes a 30 después del alta): se indica al registrar y se corrige con `PUT /compras-plazos/{id}/fecha-asiento`, que recalcula el calendario y mueve o deshace las mensualidades ya cargadas. `POST /compras-plazos/simular` y `POST /compras-plazos/{id}/fecha-asiento/simular` avisan antes de tocar un corte cerrado o pagado. Con adelantos o compra cancelada no se puede cambiar. Migración reversible `installment-posting-date`.

### Cambiado

- Cambio de compatibilidad: la mensualidad se carga al inicio de cada ciclo y cuenta en el ciclo que abre; una compra nueva carga la primera al registrarse. La migración `installments-cycle-start` ajusta los calendarios vigentes y cada compra activa recibe una sola vez la mensualidad del ciclo en curso.
- `POST /compras-plazos/{id}/pagar` queda obsoleta y responde `409` sin escribir nada; el adelanto no cambia.

## [1.2.2] - 2026-12-25

### Corregido

- La búsqueda `q` de movimientos (`GET /api/v1/movimientos`, `GET /api/v1/cuentas/{id}/movimientos` y sus `totals`) ignora acentos además de mayúsculas: "prestamo" encuentra "Préstamo" y viceversa. La ñ sigue siendo distinta de la n. Sin migración ni cambios en lo guardado.
- Las descripciones que genera el sistema salen en español y con tildes: `Pago de mensualidad:`, `Cargo de mensualidad n/N:`, `Adelanto de n mensualidades:`, `Adelanto por monto:`, `Pago de tarjeta:` (pago sin `description`), `Préstamo:` y `Devolución:`. La migración reversible `spanish-movement-descriptions` traduce los movimientos ya guardados sin tocar lo escrito por el usuario ni el historial de eventos y auditoría; los pagos de tarjetas renombradas después conservan el texto en inglés.

## [1.2.1] - 2026-12-24

### Cambiado

- Cambio de compatibilidad del tablero (N88, sin campos nuevos ni migración): `owes.cards[].dueThisMonthInCents` es toda la deuda cargada de la tarjeta (`usedCreditInCents`): lo que falta por pagar del estado cerrado (`payableInCents`), aunque venza el mes siguiente, más lo gastado después del corte (`unbilledInCents`). Con ello cambian `owes.month.cardsInCents`, `owes.month.totalInCents` y `netInCents`. La reserva de mensualidades sin cargar sigue fuera, y `upcoming`, `accounts.*`, `owed.*` y `GET /cuentas/cortes` no cambian. Nota para el frontend: el total del mes subirá; mostrar de qué se compone con `payableInCents` y `unbilledInCents`, y revisar los textos que hablen de lo que vence este mes.

## [1.2.0] - 2026-12-24

### Añadido

- Miembros de un hogar con `name` y `email` (lista, alta y cambio de rol), alta por `email` además de `userId` en `POST /grupohogares/:id/miembros` (cuenta confirmada; `422 member_not_addable` con `reason` `user_not_found` o `email_not_verified`; `429` tras 20 solicitudes por hora por persona o 60 por IP) y `myRole` y `memberCount` en cada hogar.
- Cuenta por correo: el registro envía un enlace de verificación y `User` gana `emailVerified`; `POST /auth/email-verification` (reenvío, `202`) y `/auth/email-verification/confirm` (`204`), `POST /auth/password-recovery` (`202` idéntico exista o no la cuenta) y `/auth/password-recovery/confirm` (`204`), y `POST /auth/password` (`200` con sesión nueva). Enlaces de un solo uso (24 h y 30 min) guardados solo como hash; límites de reenvío con `429` y `Retry-After`; razones `422` `token_invalid_or_expired`, `current_password_required` y `current_password_incorrect`.
- Cambiar o restablecer la contraseña revoca todas las sesiones renovables y rechaza los access tokens anteriores; cambiar el correo lo deja sin verificar, pide `currentPassword` si estaba verificado y avisa a la dirección anterior.
- Código por correo para cambiar contraseña y correo: con envío activo, `POST /auth/password` y el cambio del correo propio en `PATCH /usuarios/:id` exigen `code` (6 dígitos, 10 minutos, 5 intentos, un solo uso, pedido en `POST /auth/change-code` con la contraseña actual; `202`, o `204` si no hace falta) y el correo confirmado; razones `422` `code_required`, `code_invalid_or_expired` y `email_not_verified`; límites de 60 s, 3 por hora y 10 al día; migración reversible `account-change-code`. El `worker` necesita `JWT_SECRET`.
- Eliminación de cuenta: `GET /auth/account-deletion` (lo que la impide y lo que queda abierto en cada hogar) y `POST /auth/account-deletion` con la contraseña actual y, con envío activo, un código `delete_account` (`204`). Borra los datos privados, anonimiza el historial compartido como «Usuario eliminado», cierra las sesiones, libera el correo y avisa a la dirección anterior; `409` con `reason` `last_system_admin` o `last_group_admin`. Los miembros de un hogar ganan `deleted` y su `email` puede ser `null`. `DELETE /usuarios/{id}` aplica el mismo borrado y deja de responder `409` por cuentas o movimientos existentes. Migración reversible `account-deletion`.
- Envío por la API de Gmail (`MAIL_DRIVER=gmail`) con `none` como defecto, `npm run mail:authorize` y `npm run mail:check`; migración reversible `account-recovery` (columnas de `users`, tabla `tokens_cuenta` y siete acciones nuevas de auditoría).
- Lo que se debe pagar por el estado de cuenta ya cerrado de cada tarjeta (N82, aditivo, sin migración, SQL ni puertos nuevos): `GET /cuentas/cortes` y las tarjetas de `owes.cards[]` de `GET /tablero` ganan `statementCutOffDate` (el corte inmediatamente anterior al ciclo vigente: con `NEXT` el día del corte ya está cerrado, con `CLOSING` sigue abierto), `statementDueDate`, `daysUntilStatementDue` (negativo si ya venció), `statementBalanceInCents` (saldo al corte), `statementPaidInCents`, `payableInCents` (lo que falta por pagar de ese estado, sin cargos posteriores al corte ni más que la deuda cargada) y `unbilledInCents` (lo cargado después del corte; `payableInCents + unbilledInCents = max(saldo, 0)`). Solo la transferencia entrante a la tarjeta cuenta como pago: un ingreso o reembolso posterior al corte no baja el estado salvo por el tope de la deuda. Son `null` en tarjetas sin día de corte, en cuentas que no son `CREDIT` y, las fechas, sin `paymentDueDays`; si la franja de movimientos supera 10 000 filas los siete campos son `null` y el tablero usa la regla anterior en lugar de fallar. Se calculan en memoria con una sola lectura de movimientos para todas las tarjetas (`findByAccountsInBand`), con el mismo criterio de ciclo (`NEXT`/`CLOSING`, mensualidades, fecha de asiento) y la zona del usuario.
- Compras a plazos de todas las tarjetas (N83, aditivo, sin migración ni índices nuevos): `GET /compras-plazos` acepta `cuenta` opcional; sin ella lista las compras de todas las cuentas de crédito del usuario autenticado (nunca las ajenas, tampoco para el administrador global) con la misma paginación (`limit` hasta 100), el mismo filtro `activa` y un orden total y estable, con 200 y lista vacía si no tiene tarjetas. `sortBy` gana `nextChargeDate` (vigentes por próximo cargo ascendente con las de fecha nula al final, después las terminadas; desempate por alta y orden de registro; `desc` es el inverso exacto) y el orden por defecto sigue siendo `createdAt` descendente. Cada elemento del listado gana `accountName` (los demás endpoints de compras no cambian). Con `cuenta` el comportamiento y los errores no cambian. Se resuelve con una lectura de cuentas y una búsqueda paginada, sin N+1.
- Resumen global `GET /compras-plazos/resumen` (N83): sin parámetros, sobre las compras vigentes de todas las tarjetas propias, devuelve `totalDebtInCents`, `activePlans`, `activeCards`, las mensualidades del mes (`month`, `monthDueInCents`, `monthPlans`: mes calendario civil en la zona del usuario, con los cargos atrasados incluidos), `nextCharge` y `followingCharge` (el siguiente de otra compra), `coveredInstallments` y `totalInstallments` (solo vigentes) y `counts` (`active`, `finished`, `all`, con compras y tarjetas distintas) para el encabezado de la lista. Tres lecturas constantes (cuentas, vigentes y `countByAccounts`, método de puerto nuevo en memoria y PostgreSQL) y cálculo en memoria con las fórmulas de la entidad. Nota para el frontend (F43): tras subir `BACKEND_REF`, `api:generate` trae `cuenta` opcional, el valor `nextChargeDate` de `sortBy`, `accountName` en los elementos y la operación `getInstallmentPurchasesSummary`; pedir el resumen una vez y de nuevo tras pagar, adelantar o cancelar, sin sumar páginas.
- `GET /cuentas/{id}/ciclos` gana en `totals` `statementBalanceInCents`, `statementPaidInCents` y `payableInCents`, solo en el último ciclo cerrado (`null` en los demás y al desbordar); `chargesInCents`, `creditsInCents` y el resto no cambian.
- Gastos: `POST /gastos/repartir` y `/expenses/split` aceptan `Idempotency-Key` (repetir la misma petición responde `200` con `Idempotent-Replayed: true`; otra con la misma clave, `409`), los rechazos `422` detallan `reason`, y los gastos devuelven `categoryName` y el listado `totalInCents` del filtro completo.

### Cambiado

- Cambio de compatibilidad del tablero (N82): `owes.cards[].dueThisMonthInCents`, `owes.month.cardsInCents`, `owes.month.totalInCents` y `netInCents` dejan de tomar el saldo completo de la tarjeta. Cada tarjeta con día de corte aporta `payableInCents` si la fecha límite de su último estado cerrado es de este mes o anterior (un estado vencido y sin pagar sigue siendo deuda) o no tiene fecha límite; una tarjeta sin día de corte conserva el saldo completo. El `CARD_PAYMENT` de `upcoming.items` usa `payableInCents` y `statementDueDate`, no aparece con el estado en cero y sale con `overdue` si el estado venció; antes mostraba el saldo completo con la fecha del estado, de modo que los cargos posteriores al corte se contaban en el pago del estado cerrado. `usedCreditInCents`, `totalDebtInCents`, `owed.*`, `accounts.*` y los campos `currentPaymentDueDate` y `nextPaymentDueDate` no cambian. Nota para el frontend: mostrar `payableInCents` como lo que se debe pagar y `unbilledInCents` como lo cargado después del corte; el total del mes de un cliente que replicaba el saldo completo bajará.

### Corregido

- Los reportes y sus exportaciones responden `400 invalid_request`, y no `500`, a un `from` o `to` mal formado.
- Las tarjetas que quedaron sin recordatorio de corte se vuelven a evaluar en el siguiente barrido.
- El proceso de respaldos detiene su espera pendiente al pararse.

## [1.1.0] - 2026-12-22

### Añadido

- Sesión renovable: `register` y `login` devuelven `refreshToken` y `refreshExpiresIn` (aditivos), y `POST /auth/refresh-token` canjea el refresh token por un access token y un refresh token nuevos. El token es opaco (43 caracteres), de un solo uso y se guarda solo como hash SHA-256 en la tabla `sesiones_refresco`; inactividad de 7 días (deslizante) y vida absoluta de 30 días, configurables con `REFRESH_TOKEN_IDLE_TTL` y `REFRESH_TOKEN_ABSOLUTE_TTL`.
- Detección de reutilización: un refresh token consumido presentado tras la ventana de gracia (`REFRESH_REUSE_GRACE_SECONDS`, 10 s) revoca toda la familia y su último access token y responde `401`; dentro de la ventana responde `409` sin revocar. Tope de `REFRESH_MAX_SESSIONS_PER_USER` sesiones por usuario (la más antigua se revoca) y límite de renovaciones rechazadas por IP con `429` y `Retry-After`.
- `POST /auth/refresh-token/revoke` (público, idempotente) y `POST /auth/logout` con `refreshToken` opcional revocan la familia de la sesión; `refreshTransport: "cookie"` en `register` y `login` entrega el token en la cookie `zx_refresh` (`HttpOnly`, `SameSite=Strict`, `Path=/api/v1/auth`) y `CORS_ALLOW_CREDENTIALS` habilita credenciales solo para el origen exacto.
- Eventos de seguridad `auth.refresh_reuse_detected` y `auth.refresh_throttled`, migración reversible `session-refresh` (tabla `sesiones_refresco` y `CHECK` ampliados de `audit_logs`), `npm run sessions:purge` para purgar sesiones vencidas, OpenAPI y colección Postman con «Renovar sesion», «Revocar sesion» y un ejemplo de reutilización.
- Pagos recurrentes como recordatorios con confirmación, sin cargo automático: `POST, GET /pagos-recurrentes`, `GET, PUT, DELETE /pagos-recurrentes/:id`, `GET /pagos-recurrentes/ocurrencias` (calendario `[from, to)` de hasta 366 días con ocurrencias `CONFIRMED`, `OVERDUE` y `UPCOMING`) y `POST /pagos-recurrentes/:id/confirmaciones`, que crea el egreso vinculado y responde `{ movement, posting, account }`. Frecuencias `WEEKLY`, `MONTHLY` (ajustada al último día del mes) y `YEARLY`; `404` uniforme para pagos y cuentas ajenos, `409` por ocurrencia ya confirmada, fuera del calendario, sin saldo o crédito y por superar 100 pagos por usuario. Una cuenta de cargo de algún pago no se borra (`409`).
- Fecha de asiento: los movimientos ganan `postedDate`, `recurringPaymentId` y `occurrenceDate` (nulos por omisión); `POST` y `PUT` de movimientos aceptan `postedDate` (fecha civil entre el día del pago y 30 días después, `400` en transferencias). `posting` indica `IN_PROCESS` o `POSTED` y, en tarjetas con corte, el ciclo al que cuenta el cargo (`statement`).
- Nuevos eventos `recurring_payment.created`, `recurring_payment.updated` y `recurring_payment.deleted` (agregado `recurring_payment`, personal).
- Migración reversible `recurring-payments` (tabla `pagos_recurrentes`, columnas e índice único parcial en `movements` y `CHECK` ampliados de `eventos_dominio` y `audit_logs`), esquemas OpenAPI y colección Postman actualizados.
- Preferencias de usuario, solo de presentación: `GET` y `PATCH /usuarios/:id/preferencias` guardan `currency` (15 monedas ISO 4217 de 2 decimales, `MXN` por defecto), `theme` (`LIGHT`, `DARK` o `SYSTEM`, `LIGHT` por defecto) y `locale` (7 etiquetas `idioma-REGIÓN`, `es-MX` por defecto); `PATCH` es parcial y `null` reinicia el valor. La moneda no convierte montos ni cambia ningún DTO financiero y el `locale` no traduce mensajes ni errores. `GET /monedas` y `GET /locales` publican los catálogos. Rutas personales: `404` uniforme para ids ajenos, inexistentes o mal formados, también al administrador global; las preferencias se borran con el usuario.
- Nuevo evento `user_preferences.updated` (agregado `user_preferences`, personal), migración reversible `user-preferences` (tabla `preferencias_usuario` con JSON disperso y `CHECK` ampliados de `eventos_dominio` y `audit_logs`), OpenAPI y colección Postman actualizados.
- Listado global de movimientos `GET /movimientos`: todas las cuentas propias o las de `accountIds` (1 a 20 ids separados por comas), con orden total estable (`sortBy` y desempate por orden de inserción), `limit` por omisión 50 y máximo 200, ventana de offset de 20 000 filas (`400` con detalle en `page` si se supera), filtros `type`, `category`, `from` y `to`, y los nombres `accountName` y `destinationAccountName` en cada item. Una transferencia sale una sola vez; el `GET /accounts/{accountId}/movements` conserva sus límites (20 y 100) y su OpenAPI documenta que una transferencia aparece en ambas cuentas. Un id ajeno, inexistente o mal formado responde `404` uniforme, también al administrador global.
- Vista por ciclo de corte `GET /cuentas/{id}/ciclos` (tarjetas `CREDIT` con corte): `cutOffDate` opcional (ciclo actual por omisión), `cycle` con rango, fecha límite de pago y estado `CLOSED`, `CURRENT` o `FUTURE`, movimientos reales paginados con `posting`, `projected` con las mensualidades futuras de compras a plazos y las ocurrencias sin confirmar de pagos recurrentes, `totals` con `cycleTotalInCents` y navegación `previous` y `next` (24 ciclos atrás, 12 adelante). Una cuenta sin ciclo responde `409` y un ciclo con más de 5000 movimientos también.
- `IMovementRepository` gana `searchByAccounts` y `findByAccountsInBand` (memoria y PostgreSQL con contrato compartido), el dominio `statement-cycle` (`cycleRange`, `isCutOffDate`, `adjacentCycles`, `cycleOfInstallmentCharge`) y los esquemas OpenAPI `GlobalMovement`, `GlobalMovementPage`, `CycleMovement`, `ProjectedItem`, `CycleTotals` y `StatementCycleView`. Sin migración ni índices nuevos. Nota para el frontend: el dashboard usa `GET /movimientos?limit=N` para los movimientos recientes y `GET /cuentas/{id}/ciclos` para los próximos pagos de tarjeta.
- Búsqueda por texto y totales de movimientos: `q` (subcadena literal de `description`, sin distinguir mayúsculas pero sí acentos; 1 a 100 caracteres tras recortar, sin caracteres de control; `%`, `_` y `\` valen como texto) e `includeTotals=true` en `GET /movimientos` y en `GET /accounts/{accountId}/movements`. Con `includeTotals` la respuesta agrega `totals` con `incomeInCents`, `expenseInCents`, `transferInCents`, `netInCents` y los conteos de cada tipo, calculados con una sola agregación sobre el filtro completo (`type`, `category`, `from`, `to`, `q` y las cuentas), sin recorrer páginas; `total` pasa a ser la suma de los tres conteos y una transferencia cuenta una vez, sin dirección. Sin los parámetros nuevos las respuestas no cambian. Un `q` vacío, de más de 100 caracteres, repetido o con caracteres de control, o un `includeTotals` distinto de `true` o `false`, responde `400`; los `404` uniformes no cambian. Sin migración, extensión ni índice nuevo. Nota para el frontend: el dashboard obtiene los ingresos y egresos del mes con `GET /movimientos?includeTotals=true&from=...&to=...&limit=1`, y la búsqueda de la lista de movimientos usa `q`.
- `IMovementRepository` gana `totals` y `MovementListFilter` gana `q` (memoria y PostgreSQL con contrato compartido); esquema OpenAPI `MovementTotals` y `totals` opcional en `MovementPage` y `GlobalMovementPage`.
- Tablero de resumen `GET /tablero` (solo lectura, objeto simple sin `{ data }`, `Cache-Control: no-store`, `Allow: GET, HEAD`): en una llamada y en centavos trae `accounts` (la misma fórmula del bloque `personal` de `GET /reportes/balance`, con `byType` e `items`), lo que se debe (`owes`: total del mes civil actual, tarjetas con límite de pago y mensualidades, hogares y personas), lo que le deben (`owed`: hogares, personas y deudas personales, con quiénes y en qué concepto `LOAN`, `HOUSEHOLD_EXPENSE`, `SETTLEMENT` o `PERSONAL_DEBT`), `netInCents` orientativo, `upcoming` (pagos de tarjeta, mensualidades, pagos recurrentes y deudas, ordenados por fecha límite; las deudas de hogar no tienen fecha y van al final), `recentMovements` y `monthMovements`. Parámetros `recentLimit` (1 a 50, 10) y `upcomingDays` (1 a 90, 30); cualquier otro responde `400`.
- Reglas del tablero: el total del mes suma por tarjeta `max(saldo, 0)` si su fecha límite cae en el mes o no tiene fecha, más lo que se debe en hogares; las personas son otro corte de los mismos importes y no se suman; no se compensa entre hogares, de modo que cada cifra coincide con `GET /grupos/{id}/mi-parte`. Los nombres son solo `User.name` de quien sigue siendo miembro de un hogar con saldo (si no, `null`), nunca el correo; a lo sumo 20 hogares (`householdsTruncated`). Sin migración, SQL ni puertos nuevos; los bloques son lecturas sin transacción común y `reconciled` avisa si un hogar no cuadró. Nota para el frontend (F14): usar `owes.persons` y `owed.persons` con `kind` e `id` para enlazar a `/grupos/{id}/mi-parte/detalle?counterpartyId=` (USER) o a `/deudas-personales?contactId=` (CONTACT).
- Refactors sin cambio de respuesta para reutilizar reglas: `scheduledInstallmentCharges` (proyección de mensualidades del ciclo), `cardDebtOf` (deuda de tarjeta del resumen de cuenta) y `safeSum`.
- Lo propio frente a lo que te deben dentro de la deuda de una cuenta (aditivo, sin migración ni puertos nuevos): `GET /cuentas/{id}/resumen` gana `owedToMeInCents` (suma de lo que resta de las deudas personales `ACTIVE` ligadas a la cuenta, incluidos los préstamos de efectivo en débito y efectivo) y `ownShareInCents` (`max(0, totalDebtInCents - owedToMeInCents)` solo en tarjetas; `null` en débito y efectivo); `GET /cuentas/{id}/ciclos` gana en `totals` `owedFromChargesInCents`, `owedFromProjectedInCents`, `owedToMeInCents` y `ownShareInCents` (`null` en ciclos `CLOSED`, rotulado «Aun te deben de este ciclo») y en cada `projected` `owedToMeInCents`; `GET /tablero` gana ambas cifras en `owes.cards[]` y `accounts.items[]`. Ninguna cifra existente cambia, el agregado `accounts` y `owes.month` no ganan campos, y cada endpoint lee las deudas con una sola llamada a `findActiveByCreditor`. Nota de contrato para el frontend: el cliente segmenta la barra de uso de crédito y suma la cabecera; «Mis cuentas» reutiliza `accounts.items` de `/tablero`.
- Zona horaria por usuario (N81, aditivo, sin migración de esquema): la preferencia `timeZone` vive en el JSON de `preferencias_usuario` y `GET`/`PATCH /usuarios/:id/preferencias` la devuelven y aceptan (zona IANA del catálogo cerrado; `null` reinicia a `America/Mexico_City`). `GET /zonas-horarias` publica el catálogo (419 entradas: las zonas canónicas de `Intl.supportedValuesOf` más `UTC`, ordenadas por `code`, con `name` legible). Con ella se calculan, por dueño de la cuenta o por solicitante, el día civil de hoy, `nextCutOffDate`, `daysUntilCutOff`, las fechas límite de pago, el ciclo de cada movimiento sin `postedDate` y su `posting`, la validación de `postedDate`, el primer cargo y los cargos automáticos de mensualidades, los pagos recurrentes (`nextDueDate`, vencido, ocurrencias, confirmación), `today` y `month` del tablero, el mes de `GET /reportes/*`, `GET /gastos` y `GET /presupuestos` con `mes`, y los nombres de archivo y rótulos de las exportaciones; `GET /reportes/mensual` devuelve en `timeZone` la zona usada. Los recordatorios de corte y el cargo de mensualidades resuelven la zona de cada dueño en lote (una lectura por tanda). Los instantes y las fechas civiles ya guardadas no cambian al cambiar de zona. Nota de contrato para el frontend (F31): nueva llave `timeZone` en las preferencias, selector con `GET /zonas-horarias`, y `TIME_ZONE` del cliente debe usar la zona guardada para que servidor y cliente coincidan en el día civil; ninguna ruta, llave ni código de error existente cambia.

### Cambiado

- `POST /compras-plazos/{id}/pagar` el día del corte (N80, sin migración, SQL ni rutas nuevas): una compra a plazos registrada el día del corte con `cutOffDayPurchaseCycle` NEXT y sin ninguna mensualidad cargada (`paidInstallments` 0) ya se puede pagar ese mismo día, hasta el siguiente corte inclusive, como ya ocurría con la compra del día anterior o con `CLOSING`; antes respondía `409` ese día aunque al siguiente sí. La regla vive en `InstallmentPurchase.cycleChargeConflict` (`isCycleCharged` queda como `!== null`); el estado `paidInstallments` y el bloqueo compra -> cuenta evitan el doble cargo con el cobro automático y con solicitudes simultáneas. No cambian `firstChargeDate`, `nextChargeDateAfter` ni ninguna fecha de cargo programada; las mensualidades adelantadas (`/adelantar`, `advancedInstallments`) tampoco.
- El `409 conflict` de la regla de ciclo gana `details[0] = { field: "installmentPurchase", message }` (aditivo, el código y el mensaje general no cambian): «the installment of the current cycle is already charged» o «an installment of this purchase was already charged for the cycle that closes today»; los demás 409 de la ruta (compra cancelada o liquidada) siguen sin `details`.
- Cifras: el día del corte es el día civil en la zona del usuario (N81). La mensualidad pagada ese día es un movimiento real que `GET /cuentas/{id}/ciclos` cuenta al ciclo que cierra ese día (el `CLOSED` del 18 dic con `NEXT`) y deja de proyectarse en el ciclo del siguiente corte; la deuda total, `owedToMeInCents` y `ownShareInCents` por cuenta no cambian, solo la deuda cargada sube en la mensualidad y la reservada baja lo mismo. Nota para el frontend: la ventana de pago ahora incluye el día del corte y el 409 distingue el motivo; el cliente que replica `isCycleCharged` debe alinearse.
- Códigos de error de movimientos: el saldo insuficiente (`NegativeBalanceError`) responde `409 insufficient_funds` y el límite de crédito excedido (`CreditLimitExceededError`) `409 credit_limit_exceeded`, con `details: [{ field: "amountInCents", message, availableInCents }]` (saldo o crédito libre del propio dueño en el paso que falla; entero >= 0). El mapeo es por clase de error y alcanza a `POST`, `PUT` y `DELETE` de movimientos, `/cuentas/{id}/pagos` (saldo del origen; el tope de la deuda sigue en `conflict`), `/inversiones/{id}/aportes`, `/compras-plazos`, `/deudas-personales` y `/pagos-recurrentes/{id}/confirmaciones`. El status no cambia; los demás `409 conflict` tampoco.
- `InvalidTransferError` de `Movement.create` responde `400 invalid_request` con `details` de un campo (`destinationAccountId` o `category`). Nota para clientes: el frontend deja de inferir saldo o límite por el tipo de cuenta y lee `code`.

### Eliminado

- Se retiran los scripts externos (`scripts/official/`) y las pruebas que solo los ejecutaban; las pruebas de comportamiento que los citaban conservan sus aserciones con rutas y cuerpos literales. El job `smoke` del CI y `npm run verify:final` ejecutan ahora `npm run smoke:realtime` contra el servidor en memoria, además de la comprobación de `"queue":"degraded"` en `/health`.

## [1.0.0-final] - 2026-12-05

### Añadido

- Carga sostenida con k6 (`scripts/k6_load_test.js`, escenario `sustained`): 100 VUs con rampa de 30 s, meseta de 3 min y bajada de 15 s sobre el compose completo con el dataset `standard` de `perf:seed`; umbrales `http_req_duration` `p(95)<200` y `http_req_failed` `rate<0.01`, con reporte JSON y Markdown versionado en `perf/reports/k6/`.
- Prueba de pico (escenario `spike`): 250 VUs alcanzados en 5 s, meseta de 10 s y bajada de 5 s, solo con lecturas, sin 5xx y con el Cache Hit Ratio de Redis de 80 % o más, además de un sondeo del pool de PostgreSQL cada segundo (sin errores, sin esperas 5 s después del pico y dentro del máximo configurado).
- `GET /api/v1/metricas/rendimiento`, protegido con `METRICS_TOKEN` (`404` si no está definido, `401` sin credencial válida): contadores de caché por origen (`redis` y `memory`), `hitRatio` y estado del pool de conexiones (`max`, `total`, `idle`, `waiting`, `errors`), sin consultar PostgreSQL ni Redis.
- Canal de tiempo real `GET /api/v1/ws` (WebSocket de servidor a cliente sobre el mismo puerto): autenticación del JWT antes del `Upgrade` por el subprotocolo `bearer` o por `Authorization`, heartbeat `ping`/`pong` cada 30 s, eventos `expense.created`, `balance.changed`, `budget.exceeded` y `installment.*` aislados por hogar (la pertenencia se comprueba al emitir) y cierres `1001`, `1003`, `1009`, `1013` y `4401`; `npm run smoke:realtime` lo verifica de punta a punta.
- Guía de operación `docs/operacion.md`: instalar, levantar, operar y verificar, con el criterio de éxito de cada comando.
- Cobertura mínima de 80 % en líneas, sentencias, funciones y ramas, aplicada a `npm run test:coverage` y comprobada también con `npm run test:coverage:full`.
- Versión `1.0.0` fijada en `package.json` y `package-lock.json`, protegida con una prueba.
- Reporte final de k6 de la versión `1.0.0` en `perf/reports/k6/final.json` y `final.md`, con la carga sostenida y el pico en una sola ejecución: 122 603 peticiones, `http_req_duration` p(95) de 12,34 ms y p(99) de 21,1 ms, 0 peticiones fallidas, 0 respuestas 5xx, Cache Hit Ratio de 85,05 % y todos los umbrales aprobados; el pico con Redis detenido (`spike-redis-down`) también aprueba todos sus umbrales con 19 126 peticiones y 0 respuestas 5xx.
- Verificación de la versión: 4 492 pruebas unitarias (14 de ellas de la guardia de capas), 11 de tiempos, 970 de integración y 70 de extremo a extremo (sin omitidas), cobertura de 87,93 % de líneas en la capa unitaria, suite ofensiva 11/11 y smoke de tiempo real 14/14.
- Manejadores de `uncaughtException` y `unhandledRejection` en el servidor y el worker: registran `process_uncaught_exception` o `process_unhandled_rejection` sin pila y arrancan el cierre ordenado con código de salida 1 para que Docker reinicie el proceso.
- Eventos de log `health_database_down` y `health_database_recovered`, una vez por cambio de estado de la base.
- Pruebas de ids en mayúsculas para toda operación con parámetros (memoria y PostgreSQL), de claves de caché, de los manejadores de proceso (con base real), de logs operativos sin secretos, de la configuración de `typecheck:tests` y prueba de humo del flujo.

- Cargo automático de mensualidades de compras a plazos: cada compra guarda `chargeDay` y `nextChargeDate`, el worker barre las vencidas (`INSTALLMENTS_CHARGE_SCAN_INTERVAL_MS`, `INSTALLMENTS_CHARGE_SCAN_BATCH`, `npm run installments:charge`) y carga cada mensualidad como `EXPENSE` con la fecha del corte y `installmentNumber`; nuevo evento `installment_purchase.charged` (WebSocket `installment.charged`).
- Reserva de crédito: `installmentReservedInCents` en la cuenta, `availableCreditInCents = límite - max(saldo, 0) - reserva`, alta de compras con `409` si no cabe, `balanceInFavorInCents` en el resumen y `creditBalanceInFavorInCents` en el balance, `installmentsDueAtCutOffInCents` en los cortes y mensualidades en el aviso de corte.
- `cutOffDayPurchaseCycle` (`NEXT` o `CLOSING`) en el alta y la edición de cuentas, y `status` y `nextChargeDate` en la compra.
- Migración reversible `installments-auto-charge` (reserva, ciclo, calendario, `installment_number` e índices parciales). Su `down` falla si tras el `up` hay una tarjeta con saldo mayor que el límite (caso D9): salda o ajusta esas tarjetas antes de revertir.

- Días para pagar tras el corte de la tarjeta: `paymentDueDays` (entero de 1 a 28, opcional) en `POST /accounts`, `PUT /accounts/:id` y el recurso de cuenta, solo en tarjetas `CREDIT` con `cutOffDay` (`400` en el alta y `409` en la edición si no aplica).
- `GET /cuentas/cortes` y `GET /cuentas/:id/resumen` devuelven `paymentDueDays`, `nextPaymentDueDate`, `currentPaymentDueDate` y `daysUntilPaymentDue` (nulables); el aviso `CARD_CUTOFF_REMINDER` indica los días para pagar y la fecha límite en su mensaje.
- Migración reversible `card-payment-due-days` (`accounts.payment_due_days` con sus `CHECK` de rango y de coherencia), esquemas OpenAPI y colección Postman actualizados.

- Adelanto por monto libre en compras a plazos: `POST /compras-plazos/:id/adelantar` acepta `{ "amountInCents": X }` además de `{ "count": n }` (exactamente una clave). El monto cubre mensualidades completas desde el final y el resto queda como abono a la última (`partialPaidInCents`); la mensualidad vigente nunca baja y un monto sobre el máximo adelantable responde `409`. La compra y `pendingInstallments` ganan `partialPaidInCents` y `nextChargeAmountInCents`, y el evento `installment_purchase.advanced` añade `amountInCents` y `partialPaidInCents`.
- Migración reversible `installment-partial-credit` (`installment_purchases.partial_paid_cents` con `CHECK` de rango), esquemas OpenAPI y colección Postman actualizados.

- Abonos a tarjeta: `POST /cuentas/:id/pagos` abona parcial o totalmente a una tarjeta propia desde una cuenta propia `DEBIT` o `CASH` (`201 { payment, card, sourceAccount }`), con tope a la deuda cargada (`409` si la excede, sin deuda, con origen tarjeta o sin saldo) y sin tocar la reserva ni las mensualidades de compras a plazos; `GET /cuentas/:id/pagos` lista los pagos recibidos con paginación, `from`/`to` y orden. El pago es un `TRANSFER` ya soportado (sin migración), cuenta en `cardPayments` del reporte mensual y emite `movement.created`. Esquemas OpenAPI y colección Postman actualizados.

- Agenda de contactos privada: `POST, GET /contactos`, `GET, PATCH, DELETE /contactos/:id`, `POST /contactos/:id/archivar` y `POST /contactos/:id/restaurar` (`404` uniforme para ajenos, inexistentes o mal formados; `409` por correo o nombre activo duplicado, límite de 200 activos y 1000 totales, edición de archivados y repetir archivar o restaurar). El correo es opcional y no se vincula con usuarios; el puerto `ContactUsage` impide archivar con deudas abiertas o borrar con deudas en el historial, y `DELETE /usuarios/:id` responde `409` con contactos. Nuevos eventos `contact.created`, `contact.updated`, `contact.archived`, `contact.restored` y `contact.deleted` (agregado `contact`, personal, sin correo en la instantánea).
- Migración reversible `create-contacts` (tabla `contactos`, índices únicos parciales y `CHECK` ampliados de `eventos_dominio` y `audit_logs`), esquemas OpenAPI y colección Postman actualizados.

- Deudas personales: `POST, GET /deudas-personales`, `GET /deudas-personales/:id`, `POST /deudas-personales/:id/cobros`, `GET /deudas-personales/:id/cobros`, `POST /deudas-personales/:id/anular` y `GET /deudas-personales/resumen`. Una deuda con un contacto nace de un movimiento propio (`MOVEMENT`), de un gasto nuevo (`NEW_EXPENSE`), de una parte de una compra a plazos (`INSTALLMENT_PURCHASE`, con cuotas exigibles que se sincronizan con `pagar`, `adelantar`, el cargo automatico y `cancelar`) o de un prestamo de efectivo (`CASH_LOAN`: salida `EXPENSE` sin categoria desde una cuenta `DEBIT` o `CASH`, no anulable). Cada cobro es un `INCOME` enlazado; `Idempotency-Key` opcional en alta y cobro (`200` al repetir, `409` con otro cuerpo), serializacion por acreedor y cuenta, limites de 500 abiertas y 200 cobros.
- Reportes: el mensual suma `reimbursementsInCents`, `cashLoansInCents`, `loanRepaymentsInCents`, `netAfterReimbursementsInCents` y `netCashInCents` (tambien por cuenta); el balance personal suma `receivableInCents`, `receivableDueNowInCents` y `cashLoanReceivableInCents`; los movimientos exponen `receivable`, `reimbursement` y `cashLoan`. Los reembolsos y devoluciones no alteran gastos ni neto.
- Integridad: no se borra ni se edita (tipo, cuenta, monto por debajo de lo adeudado) un movimiento enlazado, no se tocan los `INCOME` de cobros ni la salida de un prestamo, y el puerto `ContactUsage` ya consulta las deudas reales; `DELETE /usuarios/:id` responde `409` para un acreedor.
- Eventos `personal_debt.created`, `personal_debt.collected`, `personal_debt.settled`, `personal_debt.cancelled` y `personal_debt.installments_synced` (agregado `personal_debt`, personal, sin concepto en la instantanea). Migracion reversible `create-personal-debts` (tablas `deudas_personales` y `cobros_deuda_personal`, dos columnas en `movements`, `CHECK` e indices unicos parciales); OpenAPI y Postman actualizados.

- Deudas del hogar: `POST, GET /deudas-hogar`, `GET /deudas-hogar/resumen`, `GET /deudas-hogar/:id`, `GET, POST /deudas-hogar/:id/cobros`, `POST /deudas-hogar/:id/disputar`, `POST /deudas-hogar/:id/retirar-disputa`, `POST /deudas-hogar/:id/resolver-disputa` y `POST /deudas-hogar/:id/anular`. Un miembro marca un gasto del hogar como deuda de otro miembro (`NEW_EXPENSE` crea el gasto, `EXPENSE` usa uno existente con tope de capacidad) sin repartirlo entre todos; la deuda suma al saldo cruzado y cada cobro o anulacion lo revierte. Estados `ACTIVE`, `DISPUTED`, `SETTLED` y `CANCELLED`; la disputa es del deudor y la resuelve el acreedor o un gestor. Privacidad: solo acreedor, deudor y gestores la ven (`404` uniforme para el resto de los miembros). `Idempotency-Key` en alta y cobro, limites de 200 abiertas por hogar, 100 por acreedor y 100 cobros por deuda.
- Aditivos: `ExpenseDto.debts` (solo para acreedor, deudor y gestores), `household.openDebtsInCents` y `household.disputedDebtsInCents` en el reporte de balance, y `householdDebtId` en las notificaciones. Guardas `409` al borrar un gasto con deudas, bajar su monto o repartirlo sin respaldo, quitar a un miembro con deudas abiertas, borrar un hogar con deudas abiertas y borrar un usuario con deudas.
- Eventos `household_debt.created`, `household_debt.collected`, `household_debt.settled`, `household_debt.cancelled`, `household_debt.disputed`, `household_debt.dispute_withdrawn` y `household_debt.dispute_resolved` (agregado `household_debt`, personal: solo los ve quien los realizo, sin concepto, notas ni motivo) y avisos `HOUSEHOLD_DEBT_*` para la contraparte. Migracion reversible `create-household-debts` (tablas `deudas_hogar` y `cobros_deuda_hogar`, columnas `deuda_hogar_id` y `clave_origen` en `notificaciones`, `CHECK` ampliados); OpenAPI y Postman actualizados.

- Mi parte del hogar: `GET /grupos/:id/mi-parte` (neto del solicitante, por persona, por origen y a quién pagar, con `reconciled`) y `GET /grupos/:id/mi-parte/detalle` (líneas paginadas con filtros `origin`, `type`, `counterpartyId`, `direction`, `from` y `to`). Es una vista personal de solo lectura derivada de los gastos, las deudas del hogar, los préstamos y las liquidaciones verificadas; su neto por persona coincide siempre con `/grupos/:id/balances` y `/balance`, y si una escritura concurrente impide el cuadre tras tres lecturas responde `200` con `reconciled: false` y el aviso `my_share_not_reconciled`. Exige pertenecer al hogar (`403` incluso para el administrador global) y nunca expone notas ni motivos de disputa.
- Aditivos: `shoppingListId` opcional (UUID o `null` al editar) en `POST` y `PATCH /gastos` y en el gasto `NEW_EXPENSE` de `POST /deudas-hogar`, `ExpenseDto.shoppingListId`, vínculo con listas del mismo hogar (`422` en otro caso), origen `SHOPPING_LIST` para esos gastos y origen `UTILITY` para la categoría Servicios. Migración reversible `add-expense-shopping-list` (columna `gastos.lista_compras_id`, llave foránea `RESTRICT` e índice parcial); OpenAPI y Postman actualizados.

### Cambiado

- El umbral de cobertura sube de 70 % a 80 % en las cuatro métricas.
- El compose fija `UV_THREADPOOL_SIZE=16` en `app` y `worker`: con Redis detenido, cada reintento de resolución de nombre ocupaba un hilo del pool de libuv y retrasaba las conexiones a PostgreSQL hasta dar `500` por tiempo de espera; con el valor ajustado la prueba de pico con Redis detenido da 0 respuestas 5xx.
- El escenario por defecto de k6 (`K6_SCENARIO=all`) ejecuta la carga sostenida y después el pico, sin solaparse.
- Los parámetros de ruta (`:id`, `:accountId`, `:movementId`, `:usuarioId`, `:itemId`) se leen con esquemas Zod estrictos (`param-schemas.ts`, `routeParams`) y se normalizan a minúsculas; un id mal formado, inexistente o ajeno sigue dando el mismo 404/403 de siempre, sin eco del valor.
- `GET /api/v1/health` responde `status: "degraded"` (siempre con `200`) cuando `services.database` es `down` y `"ok"` en los demás casos; el esquema `Health.status` de OpenAPI pasa a `ok | degraded`. `GET /api/health` no cambia.
- Las líneas operativas de arranque y apagado, el bus de eventos, `unit-of-work`, la proyección, el tiempo real, las notificaciones, Redis, la cola y los respaldos de caché y de login salen como JSON con eventos nuevos (`server_started`, `server_stopping`, `redis_unavailable`, `cache_fallback`, `queue_runtime_warning`, etc.) en lugar de texto `[modulo]`; la lista cerrada de `console` queda en los CLI, el cluster, la demostración del Event Loop, `queue-healthcheck` y el sink del logger.
- `docker-compose.yml`: `app` fija `stop_grace_period: 15s`, mayor que su salida forzada por defecto de 11 s.
- `npm run typecheck:tests` (`tsconfig.check.json`) comprueba tipos de `src`, `tests` y `scripts` en `init.sh` y en el job `check` de CI; ESLint cubre `scripts/` y `smoke-legacy.ts` ya no usa `any`.
- Se retiran código muerto sin consumidores (`RegisterContribution`, `CreateShoppingList`, `MarkItemPurchased`, `loadGroupNets`, `domain/types.ts`, `SplitType`, `toCrossBalanceRow`, `toStoredSecurityAuditEntry`) y los helpers `requireParam`, `requireUuidParam` y `unprocessableEntity` de `presentation/validation.ts`.

- **Ruptura intencional:** `GET /accounts/:accountId/movements` responde la página `{ data, page, limit, total, totalPages }` en lugar de un arreglo plano. Acepta `page`, `limit`, `sortBy` (`id`, `date`, `amountInCents`, `createdAt`), `order` y los filtros `type`, `category`, `from` y `to`; el orden por defecto es `date` descendente y una consulta inválida da `400`. Los clientes que leían el arreglo deben leer `data` y paginar con `limit` (máximo 100). Sin migración; OpenAPI y Postman actualizados.
- `pagar` carga la mensualidad del ciclo en curso una sola vez por ciclo (`409` si ya está cargada), `adelantar` ya no exige crédito adicional (pasa de reserva a saldo) y cancelar libera la reserva y abona lo cargado con un movimiento `INCOME` «Reembolso: …» en lugar de borrar los movimientos de la compra.
- Con un abono parcial, `adelantar` por `count` cuesta `m * count - p`, la última mensualidad se carga por `m - p`, `remainingDebtInCents` descuenta el abono y cancelar reembolsa lo cargado más el abono. Sin abono nada cambia. Los errores de validación de una unión de cuerpos nombran los campos en `details` en lugar de `body`.
- Se retira el `CHECK` `ck_accounts_credit_used`: el límite se aplica en la aplicación y un saldo a favor puede ser negativo en tarjetas.

### Corregido

- El dueño que pide su recurso con el id en mayúsculas o mixto recibe el mismo resultado en memoria y en PostgreSQL (antes 404 en memoria y 200 en PostgreSQL).
- `PUT /accounts/:accountId/movements/:movementId` ya no responde `409` al editar un ingreso que financia gastos posteriores: los abonos se aplican antes que los cargos y solo se rechaza la edición si el saldo final queda negativo o la tarjeta excede su límite.

## 0.5.0 - 2026-12-01

### Añadido

- Validación estricta de entradas: todo cuerpo y consulta de `/api/v1` rechaza claves desconocidas con `400` `invalid_request` y detalle por campo.
- Cierre de sesión con `POST /api/v1/auth/logout` (`204`, idempotente): revoca el `jti` en Redis con TTL igual a la expiración restante; `authenticate` rechaza con `401` tokens revocados, alterados, expirados o con `alg` `none`, y con Redis caído sigue disponible con respaldo en memoria.
- Gastos con folio consecutivo por hogar (`GAS-000001`, sin huecos) en `POST /api/v1/expenses` (`201`), `GET /api/v1/expenses` y `GET /api/v1/expenses/{id}`, con `409` ante colisión.
- Cuentas, movimientos y cancelación de compras a meses bajo `/api/v1` (`/accounts`, `/accounts/:accountId/movements`, `/installment-purchases/:id/cancel`) con autenticación y esquemas estrictos; las rutas `/api/accounts` retiradas responden `404`.
- Límite de cuerpo de 102 400 bytes configurable con `HTTP_BODY_LIMIT_BYTES` (`413` uniforme), `X-Frame-Options: DENY` con CSP `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, sin `X-Powered-By`, y `POST /api/v1/auth/login` con `429` y `Retry-After` tras 5 fallos consecutivos por correo e IP, con desbloqueo temporal.
- Registro JSON estructurado (`at`, `level`, `event`, `requestId`) con `LOG_LEVEL`, redacción de secretos, tokens, contraseñas y correos, y cabecera `X-Request-Id` en toda respuesta.
- Auditoría BOLA/IDOR con una matriz de 107 operaciones por 6 actores (642 celdas) en memoria y en PostgreSQL, y escenarios de carrera sobre ambos almacenes.
- Verificación de la versión: 2 989 pruebas unitarias, 715 de integración y 10 de extremo a extremo en verde con PostgreSQL y Redis reales, cobertura de 87,1 % en líneas, y suite ofensiva 11/11.

### Cambiado

- El recurso ajeno responde `404` uniforme, sin revelar su existencia; el método PUT sobre `/api/v1/grupohogares/{id}` responde `405` con `Allow` a quien no gestiona el hogar, y `403` solo a no administradores en usuarios y audit-logs.
- Bloqueo pesimista `FOR UPDATE` con orden único (cuentas, compra a cuenta, hogar con relectura) y `409` declarado en escrituras concurrentes.

### Corregido

- Diez carreras reales en PostgreSQL detectadas por los escenarios de concurrencia quedan resueltas con el bloqueo anterior.

## 0.4.0 - 2026-11-29

### Añadido

- Exportación del reporte ejecutivo del hogar en CSV: `GET /api/v1/reports/export-csv` y su alias `GET /api/v1/reportes/exportar/csv` (misma operación, mismos filtros, autorización, tope y errores que Excel y PDF). UTF-8 con marca BOM, filas `\r\n` (RFC 4180), importes en pesos sin símbolo, escapado de comillas, comas y saltos de línea y guarda contra inyección de fórmulas (apóstrofo delante de textos que empiezan por `=`, `+`, `-` o `@`). Se genera en el pool de hilos con la tarea `reports.export-csv`; responde `422` por exceso de filas o de tamaño, `503` y `504` ante un pool saturado o lento, y no se cachea.
- Contrato de `GET /api/v1/health` fijado con pruebas: `status: "ok"`, `timestamp` ISO 8601 y `services.database` (`up`, `down` o `disabled`) con `200` aunque la base caiga, sin filtrar el motivo del fallo; comprobado también contra PostgreSQL real.
- `npm run verify:final`: verificación de cierre reproducible que encadena `./init.sh` con integración y servicios obligatorios, `format:check`, cobertura con umbral de 70 % y `docker compose config -q`; sale con 0 solo si todo pasa.
- Auditoría de rutas y pruebas de contrato de respuestas contra el documento OpenAPI (ajv), que exigen documentar toda ruta montada bajo `/api/v1`; colección Postman generada desde ese documento con `npm run postman:export` (`postman/sgfpc.postman_collection.json` y entorno).
- Respaldo y restauración de PostgreSQL: script `pg-backup` con retención, verificación y restauración, servicio `backup` en el compose y los comandos `npm run docker:backup` y `npm run docker:backup:list`.
- Suite por capas con sufijos propios (`*.test.ts` unitarias, `*.itest.ts` de integración, `*.e2e.ts` de extremo a extremo y `*.timing.ts` de tiempos), inventario y guardia automática de capas, `REQUIRE_SERVICES=1` para que la ausencia de PostgreSQL o Redis sea un fallo, prueba E2E del flujo clave contra el servidor real y capa de tiempos con reintentos acotados.
- Cobertura con c8 (`npm run test:coverage`, umbral de 70 % en líneas, sentencias, funciones y ramas), variante que fusiona unitarias, integración y E2E (`npm run test:coverage:full`) y job de CI que publica el informe.

- Verificación de la versión con `npm run verify:final` en verde: 2634 pruebas unitarias, 14 de la guardia de capas, 11 de tiempos, 644 de integración y 10 de extremo a extremo (sin omitidas), cobertura de 86,9 % en líneas y sentencias, 96,03 % en ramas y 90,36 % en funciones (umbral 70 %).

### Cambiado

- Las exportaciones de reportes (`/reportes/exportar/*`) se excluyen de la compresión HTTP para conservar un `Content-Length` exacto; el CSV es comprimible y de otro modo lo perdería.
- Los pasos de CI ejecutan también integración, E2E y tiempos.

### Corregido

- El esquema OpenAPI del historial de liquidaciones admite `null` en `fromStatus`, como ocurre con la primera transición.

## 0.4.0 - 2026-11-25

### Añadido

- Reportes del hogar y personales bajo `/api/v1/reportes`: `GET /api/v1/reportes/balance`, `GET /api/v1/reportes/distribucion-gastos`, `GET /api/v1/reportes/gasto-vs-presupuesto` y `GET /api/v1/reportes/analitica` (serie mensual, tendencia, comparativa por miembro y deudas netas simplificadas), con filtros por mes o rango, importes en centavos enteros y `403` a quien no pertenece al hogar.
- Exportación a Excel y PDF: `GET /api/v1/reportes/exportar/excel` y `GET /api/v1/reportes/exportar/pdf`, con la ventana por defecto de los últimos 6 meses, nombre de descarga con fechas, tope de filas y de tamaño (`422`) y sin datos personales.
- Pool de cómputo en hilos (`workerpool`, con modo `inline`) que ejecuta las agregaciones y la generación de archivos fuera del Event Loop, con cola acotada (`503` con `Retry-After`), tiempo límite (`504`) y estado en `GET /api/v1/health`.

## 0.3.0 - 2026-11-22

### Añadido

- Eventos de dominio con bandeja de salida transaccional y consulta `GET /api/v1/eventos`.
- Bitácora de auditoría inmutable de escrituras y de eventos de seguridad (accesos denegados), consultable en `GET /api/v1/audit-logs`.
- Proyección CQRS del resumen del hogar, consultable en `GET /api/v1/grupos/{id}/resumen` con consistencia eventual.

## 0.3.0 - 2026-11-17

### Añadido

- Máquina de estados de las liquidaciones con historial: `PATCH /api/v1/liquidaciones/{id}/estado`, transiciones con nombre y `GET /api/v1/liquidaciones/{id}/historial`.
- Cola de trabajos BullMQ con reintentos y cola de mensajes fallidos, y notificaciones a las partes de una liquidación: `GET /api/v1/notificaciones`, `GET /api/v1/notificaciones/unread-count` y `PATCH /api/v1/notificaciones/{id}/leida`; el worker se ejecuta junto al compose.
- Reparto de gastos entre participantes (`POST /api/v1/gastos/repartir`), balances del hogar y plan de deudas simplificado en `GET /api/v1/grupos/{id}/deudas`.

## 0.2.0 - 2026-11-15

### Añadido

- Saldos cruzados por hogar y `GET /api/v1/grupos/{id}/balances`, con migración y pruebas de retroceso.
- Transacciones atómicas: bloqueo del hogar, reintento ante conflictos y pruebas de concurrencia e interbloqueo.
- Liquidación atómica de deudas: `POST /api/v1/liquidaciones/saldar`.
- Integración continua en GitHub Actions.

### Corregido

- 2026-11-19: se incorpora el catálogo público `GET /api/v1/items`, el script de carga con k6 y el arnés de pruebas ampliado.

## 0.2.0 - 2026-11-12

### Añadido

- Filtros, orden y paginación en los listados, con `400` ante consultas inválidas y el alias `/api/v1/liquidaciones`.
- Caché de lectura con Redis y LRU en memoria, con invalidación por escritura, estado en `GET /api/v1/health` y cabecera opcional `X-Cache`.
- Presupuestos por categoría con control de solapamiento y bloqueo consultivo (`GET /api/v1/presupuestos` y `POST /api/v1/presupuestos`) y el alias `/api/v1/categories` de las categorías de gasto.
- Análisis de rendimiento de consultas: datos sintéticos, planes de ejecución, experimento de índices y script de carga.

### Cambiado

- El costo mínimo de bcrypt sube y el valor por defecto es 12.
- La paginación omite la consulta de conteo en páginas parciales.

### Seguridad

- Tras fallos repetidos de inicio de sesión, `POST /api/v1/auth/login` responde `429` con `Retry-After`; el control usa Redis con respaldo en memoria.

## 0.1.0 - 2026-11-08

### Añadido

- Modelo de datos del hogar: categorías de gasto, gastos, participaciones y liquidaciones, con adaptadores en memoria y en PostgreSQL.
- Recursos bajo `/api/v1`: `GET /api/v1/categoriagastos`, `GET /api/v1/gastos`, `GET /api/v1/participaciongastos`, `GET /api/v1/liquidacionpagos` y `GET /api/v1/grupohogares`, autorizados por el rol del usuario en el hogar.

## 0.1.0 - 2026-11-05

### Añadido

- Arquitectura limpia (dominio, aplicación, infraestructura y presentación) con persistencia en PostgreSQL, migraciones y datos de semilla.
- Autenticación con JWT y contraseñas con bcrypt: `POST /api/v1/auth/register`, `POST /api/v1/auth/login` y `GET /api/v1/auth/me`, con errores tipados y validación de entradas.
- Roles de usuario y de hogar con matriz de permisos y gestión de roles (`GET /api/v1/usuarios` y `PATCH /api/v1/usuarios/{id}/rol`).
- Cliente de Redis tolerante a caídas, patrón Singleton para las conexiones y `GET /api/v1/health` con el estado de cada servicio.
- Imagen de Docker de la aplicación y servicio en el compose.
- Documentación OpenAPI con Swagger UI en `/api/docs` y el documento en `/api/docs-json`.

### Seguridad

- Secreto JWT de desarrollo solo fuera de producción.

[Sin publicar]: https://github.com/suspecttaco/zephyrus_backend/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.3.1...v2.0.0
[1.3.1]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/suspecttaco/zephyrus_backend/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/suspecttaco/zephyrus_backend/releases/tag/v1.1.0
