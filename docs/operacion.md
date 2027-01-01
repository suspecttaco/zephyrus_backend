# Guía de operación: instalar, levantar, operar y verificar

Ruta de lectura para empezar: qué instalar, cómo arrancarlo, qué hacer a diario y cómo comprobar que funciona. Reúne el orden, los comandos mínimos y el criterio de éxito de cada paso; el detalle vive en el [README](../_old_README.md), al que cada tabla enlaza. Todos los comandos se ejecutan desde `sgfpc/`.

Orden recomendado: [Instalar](#instalar), [Levantar](#levantar), [Operar](#operar), [Verificar](#verificar). Lo que aún no existe está en [Pendiente de documentar](#pendiente-de-documentar).

## Instalar

| Requisito                   | Versión o nota                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------- |
| Node.js y npm               | Node 26, la versión del `Dockerfile` (`NODE_VERSION=26`) y de CI; `package.json` no fija `engines`    |
| Docker con Compose v2       | Solo para PostgreSQL, Redis y el camino Docker                                                        |
| `openssl`                   | Para generar secretos                                                                                 |
| [k6](https://k6.io/)        | Opcional, solo para `npm run perf:k6`; no se instala con npm                                          |

```bash
npm ci
cp .env.example .env
```

`.env.example` trae valores de desarrollo que bastan para el camino en memoria. Variables que importan al instalar (tabla completa en [Variables de entorno](../_old_README.md#variables-de-entorno)):

- `JWT_SECRET`: obligatorio con `NODE_ENV=production`, de 32 bytes o más y sin el prefijo `dev-only-`. Genéralo con `openssl rand -base64 48` (ver [Tokens de acceso](../_old_README.md#tokens-de-acceso-jwt)).
- `SEED_DEMO_PASSWORD`: contraseña de los usuarios demo; obligatoria para `npm run db:seed`.
- `METRICS_TOKEN`: opcional, 16 caracteres o más; habilita `GET /api/v1/metricas/rendimiento`.

Éxito: `npm ci` termina con 0 y existe `.env`.

## Levantar

Los tres caminos se comprueban igual: `GET /api/v1/health` responde `200` con `"status":"ok"` y el bloque `services` (ver [Salud de servicios](../_old_README.md#salud-de-servicios)).

```bash
curl http://localhost:3000/api/v1/health
```

| Camino                      | Pasos                                                                                                                                   | `services` esperado                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| En memoria, sin servicios   | `npm run dev` (o `npm run build && npm start`)                                                                                          | `database` y `redis` `disabled`; `cache` y `queue` `degraded` |
| Local con PostgreSQL y Redis | `npm run db:up && npm run redis:up`; en `.env` `PERSISTENCE_DRIVER=postgres`; `npm run db:migrate`; `npm run db:seed`; `npm run dev`; en otra terminal `npm run worker` | los cinco servicios `up`                              |
| Docker                      | `JWT_SECRET` real en `.env`; `npm run docker:up`; `npm run docker:ps`                                                                   | los cinco servicios `up`                              |

- **En memoria:** los datos se pierden al reiniciar. Detalle en [Ejecutar el servidor](../_old_README.md#ejecutar-el-servidor).
- **Local:** la aplicación nunca migra por sí sola y sale con código 1 si hay migraciones pendientes; `db:migrate` va antes de arrancar. Detalle en [Base de datos (PostgreSQL)](../_old_README.md#base-de-datos-postgresql) y [Cola de trabajos (BullMQ)](../_old_README.md#cola-de-trabajos-bullmq).
- **Docker:** `docker:up` lee `.env`, que debe llevar un `JWT_SECRET` real (`openssl rand -base64 48`). El contenedor aplica las migraciones al arrancar, nunca siembra y rechaza un `JWT_SECRET` de ejemplo. Detalle en [Docker](../_old_README.md#docker).
- **Tiempo real:** el mismo proceso atiende `GET /api/v1/ws` (WebSocket con el JWT en el subprotocolo `bearer`); `WS_ENABLED=false` lo apaga. Detalle en [Tiempo real (WebSockets)](../_old_README.md#tiempo-real-websockets).
- **Apagado:** `Ctrl+C` (SIGINT/SIGTERM) cierra los sockets, HTTP, worker, cola, Redis y persistencia en orden ([Despliegue horizontal y cierre](../_old_README.md#despliegue-horizontal-y-cierre)); `npm run docker:down`, `npm run db:down` bajan los contenedores sin borrar volúmenes.

Éxito: el `curl` devuelve `200` y, en los caminos con servicios, ninguno de los servicios aparece `down` ni `degraded`.

## Operar

| Tarea                               | Comando                                                              | Detalle en el README                                                                            |
| ----------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Respaldar la base                   | `npm run docker:backup`, `npm run docker:backup:list`                | [Respaldo y restauración de la base](../_old_README.md#respaldo-y-restauración-de-la-base)           |
| Restaurar un respaldo               | `pg-backup.sh restore` dentro del servicio `backup`                  | [Respaldo y restauración de la base](../_old_README.md#respaldo-y-restauración-de-la-base)           |
| Migrar, revisar o revertir esquema  | `npm run db:migrate`, `npm run db:status`, `npm run db:rollback`     | [Base de datos (PostgreSQL)](../_old_README.md#base-de-datos-postgresql)                             |
| Ejecutar el worker de la cola       | `npm run worker` (local), `npm run start:worker` (compilado)         | [Cola de trabajos (BullMQ)](../_old_README.md#cola-de-trabajos-bullmq)                               |
| Revisar y reintentar trabajos muertos | `npm run queue:dlq -- list`, `retry`, `discard`, `stats`           | [Dead letter queue](../_old_README.md#dead-letter-queue)                                             |
| Reconstruir la proyección del hogar | `npm run projections:rebuild`                                        | [Proyección CQRS (resumen del hogar)](../_old_README.md#proyección-cqrs-resumen-del-hogar)           |
| Leer logs                           | `npm run docker:logs`; nivel con `LOG_LEVEL`                         | [Registro estructurado (JSON)](../_old_README.md#registro-estructurado-json)                         |
| Comprobar salud                     | `curl http://localhost:3000/api/v1/health`, `npm run docker:ps`      | [Salud de servicios](../_old_README.md#salud-de-servicios)                                           |
| Leer métricas de rendimiento        | `GET /api/v1/metricas/rendimiento` con `Authorization: Bearer <METRICS_TOKEN>` | [Pruebas de pico (k6) y métricas de rendimiento](../_old_README.md#pruebas-de-pico-k6-y-métricas-de-rendimiento) |
| Medir carga                         | `npm run perf:seed -- --profile standard`, `npm run perf:k6`; reportes en `perf/reports/k6/` | [Pruebas estrictas y carga](../_old_README.md#pruebas-estrictas-y-carga)             |
| Rotar el secreto JWT                | `JWT_SECRET` nuevo y `JWT_SECRET_PREVIOUS` con el anterior           | [Tokens de acceso (JWT)](../_old_README.md#tokens-de-acceso-jwt)                                     |
| Ajustar el canal de tiempo real     | `WS_HEARTBEAT_INTERVAL_MS`, `WS_MAX_CONNECTIONS_PER_USER`, `WS_MAX_BUFFERED_BYTES`, `WS_ALLOWED_ORIGINS` | [Tiempo real (WebSockets)](../_old_README.md#tiempo-real-websockets) |
| Escalar workers                     | `docker compose ... up -d --build --scale worker=3`                  | [Despliegue horizontal y cierre](../_old_README.md#despliegue-horizontal-y-cierre)                   |

Éxito de cada fila: el comando sale con 0 y su salida coincide con lo que describe la sección enlazada.

## Correos de cuenta

Verificación de correo, recuperación de contraseña y avisos de cambio. Con `MAIL_DRIVER=none` (defecto) no se envía ni se genera ningún enlace; `console` y `file` sirven para desarrollo y en producción abortan el arranque. Las variables están en `.env.example`. Sin Redis la cola vive en memoria: un reinicio pierde los envíos pendientes y la persona vuelve a pedirlos.

Con envío activo (`MAIL_DRIVER` distinto de `none`), cambiar la contraseña o el correo exige la contraseña actual, el correo confirmado y un código de 6 dígitos enviado al correo actual: vale 10 minutos, admite 5 intentos, sirve una vez y se pide como mucho 1 vez cada 60 s, 3 por hora y 10 al día por cuenta y propósito. Quien escribió mal su correo o perdió el acceso a él pide el cambio a soporte (ver «Soporte de cuentas»). Los códigos se guardan como HMAC con una clave derivada de `JWT_SECRET`, así que el proceso `worker` necesita el mismo `JWT_SECRET` que la API (compose ya se lo pasa); rotarlo solo anula los códigos pendientes. Las cuentas de dominios reservados (la demo `@zephyrus.test`) no reciben correo con Gmail y no podrán hacer esos cambios.

Configuración de Gmail en Google Cloud:

1. Cuenta Gmail emisora con verificación en dos pasos.
2. En console.cloud.google.com, con esa cuenta, crea un proyecto y habilita **Gmail API**.
3. Google Auth Platform: nombre de la app y correo de soporte; audiencia **External** (no "Personal", que no se puede cambiar después).
4. Data Access: añade solo `https://www.googleapis.com/auth/gmail.send`.
5. Audience: **Publish app** (estado In production). En Testing el refresh token caduca a los 7 días.
6. Clients: crea un cliente OAuth de tipo **Desktop app** y guarda el ID y el secreto fuera de git.
7. En local, con `GMAIL_CLIENT_ID` y `GMAIL_CLIENT_SECRET` en `.env`, ejecuta `npm run mail:authorize`, entra con la cuenta emisora y acepta el aviso "Google no ha verificado esta app" (Configuración avanzada). Copia el refresh token impreso.
8. Con `MAIL_DRIVER=gmail`, `APP_PUBLIC_URL`, `MAIL_FROM_ADDRESS` y los tres `GMAIL_*` en `.env` (con `none` el comando no comprueba nada y sale con error), comprueba con `npm run mail:check` y envía una prueba con `npm run mail:check -- --to <correo>`.

Orden de despliegue:

1. Backend con `MAIL_DRIVER=none` (aplica la migración; no cambia el comportamiento actual).
2. Revisa `TRUST_PROXY` y `REDIS_URL` del entorno: los límites por IP dependen de la primera y, sin la segunda, se reinician con el proceso.
3. Frontend con las pantallas de verificación y recuperación.
4. En el backend, `APP_PUBLIC_URL`, `GMAIL_*`, `MAIL_FROM_ADDRESS` y `MAIL_DRIVER=gmail`.

El código de cambio exige publicar a la vez el backend y el frontend que tiene su campo: con `MAIL_DRIVER=gmail`, un frontend anterior recibe `422` al cambiar contraseña o correo. Marcha atrás: `MAIL_DRIVER=none` (apaga todo el correo y con él esta protección) o la versión anterior.

Éxito: `mail:check` sale con 0 y el correo de prueba llega. Si el permiso se revoca aparece el log `mail_auth_failed` al arrancar o en la comprobación diaria; repite el paso 7 y actualiza `GMAIL_REFRESH_TOKEN`.

## Soporte de cuentas

El administrador del sistema nunca ve ni fija contraseñas ni enlaces. Antes de actuar verifica la identidad de la persona fuera de la app (videollamada, en persona o un dato que solo ella conozca) y escribe en el motivo cómo lo hizo, sin datos sensibles. Las dos acciones exigen envío de correo (sin él, `422 mail_disabled`) y no se permiten sobre uno mismo ni sobre otro administrador.

- `GET /api/v1/soporte/usuarios/{id}`: correo, estado y solicitud abierta.
- `POST /api/v1/soporte/usuarios/{id}/enlace-contrasena`: envía al correo actual un enlace de 30 minutos (1 cada 10 minutos, 3 cada 24 horas).
- `POST /api/v1/soporte/usuarios/{id}/cambio-correo`: la persona confirma desde el correo nuevo (48 horas); el correo anterior recibe un aviso para cancelar y el cambio se aplica 24 horas después de que ese aviso salga. Si no sale en 48 horas, la solicitud falla (`notice_undeliverable`). Máximo 3 por cuenta cada 30 días y 5 por administrador cada 24 horas.
- `GET /api/v1/soporte/solicitudes` y `DELETE /api/v1/soporte/solicitudes/{id}`: seguimiento y cancelación. La persona también cancela desde `DELETE /api/v1/auth/email-change`.

Al aplicarse, la cuenta queda con el correo nuevo confirmado, sin contraseña y sin vínculo de Google (salvo que sea esa dirección), con todas las sesiones cerradas; la persona crea su contraseña con el enlace que recibe. Tras desvincular Google, entrar con la cuenta Google anterior no abre esta cuenta: crea una nueva y vacía, así que conviene avisar a la persona de que entre con el correo nuevo. Cambiar el correo desde la propia cuenta cancela la solicitud pendiente. Los dos correos posteriores al cambio (el enlace al correo nuevo y el aviso al anterior) se reintentan durante 48 horas; si no salen, la persona usa «olvidé mi contraseña» con el correo nuevo. El proceso de la API atiende las solicitudes al arrancar y cada 60 segundos: tras un reinicio retoma lo pendiente. Los correos de soporte cuentan contra el tope diario. No hay marcha atrás automática: si el cambio fue un error, se pide otro. La bitácora guarda quién hizo cada paso, sin correos ni motivo.

## Entrar con Google

Opcional: con `GOOGLE_AUTH_CLIENT_ID` y `GOOGLE_AUTH_CLIENT_SECRET` la API ofrece entrar, registrarse y vincular una cuenta de Google. Sin ninguna de las dos arranca igual y `GET /api/v1/auth/providers` responde `{"google":false}`; con una sola no arranca. No usa scripts de Google ni cambia la CSP. Las variables están en `.env.example`.

Consola de Google Cloud (cliente distinto del de Gmail):

1. Google Auth Platform, audiencia **External**, nombre visible **Zaldeo** y correo de soporte.
2. Audience: **Publish app** (In production). En Testing solo entran los usuarios de prueba.
3. Data Access: solo `openid`, `email` y `profile`; no requieren verificación de Google.
4. Clients: cliente OAuth de tipo **Web application** con una URI de redirección por entorno, exactamente `APP_PUBLIC_URL` + `/api/v1/auth/google/callback`. Guarda el ID y el secreto fuera de git.

Despliegue en Render:

1. Publica el backend (aplica la migración; sin variables nada cambia para nadie).
2. Define `APP_PUBLIC_URL` (origen `https` del frontend, no el del backend; obligatoria aunque `MAIL_DRIVER=none`), `GOOGLE_AUTH_CLIENT_ID` y `GOOGLE_AUTH_CLIENT_SECRET`.
3. Comprueba `TRUST_PROXY` (abajo).
4. Publica el frontend con el botón.
5. Comprueba a mano, desde el dominio público y con una cuenta Gmail real: registrarse, salir, volver a entrar, vincular y desvincular desde el perfil.

Con `MAIL_DRIVER=none` las cuentas creadas con Google pueden entrar, pero no crear contraseña, cambiar el correo ni eliminarse (`422` con razón `email_code_unavailable`).

### `TRUST_PROXY` al desplegar

Cada IP admite `GOOGLE_AUTH_RATE_LIMIT_IP_MAX` retornos de Google (30) cada 15 minutos, y los frenos del login y del correo también van por IP. Con `TRUST_PROXY` mal ajustado todas las personas comparten la IP de un proxy, y con ella esos 30 retornos. No supongas cuántos saltos hay: compruébalo.

1. Fija un valor y entra con una cuenta desde una red cuya IP pública conozcas.
2. Como administrador, mira en `GET /api/v1/bitacora` la IP de ese `auth.login_succeeded`. Debe ser tu IP pública; si es la de un proxy, falta al menos un salto.
3. Repite el login enviando `X-Forwarded-For: 203.0.113.7`, por el dominio público y también contra la URL directa del backend. Si la bitácora registra `203.0.113.7`, hay saltos de más y cualquiera puede falsificar su IP.

### Cambio de dominio

1. Añade en el cliente OAuth la URI de retorno del dominio nuevo, sin quitar la anterior.
2. Cambia `APP_PUBLIC_URL` y redespliega. Desde ese momento el retorno y los enlaces de correo usan el dominio nuevo, y quien entre por el anterior debe pasar al nuevo: la cookie del flujo no cruza de un dominio a otro.
3. Cuando nadie use el dominio anterior, quita su URI.

### Marcha atrás

Quita `GOOGLE_AUTH_CLIENT_ID` y `GOOGLE_AUTH_CLIENT_SECRET`: el botón desaparece y los vínculos se conservan. Las cuentas sin contraseña entran con «olvidé mi contraseña», que necesita el correo activo. No reviertas la migración: borra los vínculos.

Éxito: `GET /api/v1/auth/providers` responde `{"google":true}` y la comprobación manual termina en la aplicación con la sesión abierta.

## Invitaciones a hogares

A un hogar solo se entra con una invitación que la propia persona acepta; `POST /api/v1/grupohogares/{id}/miembros` ya no existe (`405`).

| Ruta                                                           | Quién                   | Respuesta                                                        |
| -------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| `POST /api/v1/grupohogares/{id}/invitaciones` `{role?}`        | Administrador del hogar | `201` con el código (solo aquí); `409 limit_reached`             |
| `GET /api/v1/grupohogares/{id}/invitaciones`                   | Administrador del hogar | `200` con las vigentes, sin código                               |
| `DELETE /api/v1/grupohogares/{id}/invitaciones/{invitationId}` | Administrador del hogar | `204`; `404` si no es del hogar                                  |
| `POST /api/v1/invitaciones/consultar` `{code}`                 | Cualquier usuario       | `200`; `404 invitation_not_available`; `429`                     |
| `POST /api/v1/invitaciones/aceptar` `{code}`                   | Cualquier usuario       | `200` con el hogar; `404 invitation_not_available`; `409`; `429` |

El código (12 caracteres, `XXXX-XXXX-XXXX`) sirve una vez, vence a los 7 días y la base solo guarda su SHA-256; viaja siempre en el cuerpo, nunca en la ruta. Deja de valer si quien lo creó ya no administra el hogar. La cuenta Lectora puede aceptar y salir de un hogar.

Publicar backend y frontend a la vez: se retira una ruta. La migración `1793789040000-create-household-invitations` crea la tabla `invitaciones_hogar`; las pertenencias existentes no cambian.

## Límites por usuario

Topes de recursos vivos; rebasarlos responde `409 limit_reached` con `resource` y `limit`. Quien ya esté por encima conserva todo y solo se rechazan las altas nuevas; los administradores no tienen excepción.

| Ámbito           | Topes                                                                                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Usuario          | 30 cuentas, 10 hogares, 100 compras a plazos activas, 200 contactos activos y 1000 en total, 100 pagos recurrentes, 500 deudas personales abiertas, 15 categorías activas y 100 propias contando las archivadas                                                           |
| Hogar            | 20 miembros, 10 invitaciones vigentes, 100 presupuestos con periodo sin terminar, 100 listas de compras abiertas, 100 préstamos sin liquidar, 50 inversiones activas, 200 deudas abiertas y 100 por acreedor, 15 categorías activas y 100 propias contando las archivadas |
| Lista o deuda    | 200 artículos por lista, 200 cobros por deuda personal y 100 por deuda del hogar                                                                                                                             |

Movimientos, gastos, liquidaciones, cobros, aportes y rendimientos no tienen tope total. `GET /api/v1/limites` y `GET /api/v1/grupos/{id}/limites` informan del uso.

Frenos, con `0` para desactivarlos (un valor inválido impide el arranque):

| Variable                      | Defecto | Efecto                                                                                                                                                          |
| ----------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `USER_WRITE_QUOTA_PER_DAY`    | 500     | `POST`, `PUT`, `PATCH` y `DELETE` por usuario en 24 horas; después, `429 write_quota_exceeded`. No cuentan `/auth/*`, borrar un usuario, las vistas previas de compras a plazos (alta, fecha de asiento y edición) ni marcar notificaciones leídas |
| `REGISTER_RATE_LIMIT_IP_HOUR` | 10      | Registros con contraseña por IP y hora (`429 too_many_requests`)                                                                                                |
| `REGISTER_RATE_LIMIT_IP_DAY`  | 30      | Registros con contraseña por IP cada 24 horas                                                                                                                    |
| `INVITATION_RATE_LIMIT_USER_HOUR` | 20  | Intentos de consultar o aceptar una invitación por usuario y hora, sumados (`429 too_many_requests`)                                                               |
| `INVITATION_RATE_LIMIT_IP_HOUR`   | 60  | Los mismos intentos por IP (`/64` en IPv6) y hora                                                                                                                  |

Los contadores viven en Redis (o en memoria) y, si fallan, la petición se permite. El freno por IP depende de `TRUST_PROXY`: mal ajustado, todos comparten IP. Las filas de seguridad de ruido (fallos de acceso, frenos y denegaciones) se limitan a 2000 al día por proceso. Las pruebas de carga y de extremo a extremo que registren muchos usuarios o acepten muchas invitaciones desde una IP deben poner estas variables a `0`.

## Categorías

Cada usuario (`/api/v1/categorias`) y cada hogar (`/api/v1/grupos/{id}/categorias`, escritura solo de `GROUP_ADMIN`) tienen su lista: las predeterminadas, que se pueden renombrar y quitar salvo «Otro»/«Otros», más las propias. Quitar una con registros la archiva; el historial no cambia. `/api/v1/categoriagastos` queda de solo lectura (`POST`, `PATCH` y `DELETE` responden `405`). Publicar backend y frontend a la vez: el contrato cambia.

### Antes de publicar

Con permiso y en solo lectura sobre producción:

```sql
SELECT count(*) FROM categorias_gasto;
SELECT id, nombre FROM categorias_gasto WHERE id::text NOT LIKE 'c0000000-0000-4000-8000-00000000000%';
SELECT id, nombre FROM categorias_gasto WHERE id IN ('c0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000007');
```

Con más de 15 filas, los hogares conservan todas pero no pueden crear ni restaurar hasta bajar de 15. La segunda consulta lista las no sembradas, que siguen como predeterminadas de todos los hogares y ya no se pueden editar por HTTP. La tercera confirma «Servicios» y «Otros»; si faltan, la migración las crea. Comprueba además que hay un respaldo restaurable.

### Marcha atrás

**Primero** `npm run db:rollback` (en el contenedor, `node dist/infrastructure/postgres/cli/db.js rollback`) y después despliega la versión anterior: volver solo el código la deja sin conocer las categorías propias.

La migración `1793789220000-installment-purchase-edit` añade la categoría a las compras a plazos y el evento `installment_purchase.updated`. Revertirla borra esos eventos, sus filas de `audit_logs` y la categoría de las compras; los movimientos conservan la suya. Se revierte antes que `editable-categories`.

Antes de revertirla, guarda la categoría de las compras fuera de la base (la reversión no deja respaldo):

```sql
SELECT id, category, categoria_propia_id FROM installment_purchases WHERE category IS NOT NULL;
```

Si se vuelve a subir, todas las compras quedan sin categoría: sus cargos futuros nacen sin ella y sus cargos antiguos conservan la que tenían. Enviar `category: null` no los limpia, porque la compra ya está sin categoría. Para recuperar, con la aplicación detenida, restaura cada fila guardada con `UPDATE installment_purchases SET category = '<category>', categoria_propia_id = <categoria_propia_id> WHERE id = '<id>';`. Una categoría propia solo se puede restaurar si `categorias_propias` todavía la tiene, así que va antes de revertir `editable-categories`.

Desde esta versión `PATCH /api/v1/compras-plazos/{id}` también corrige total y mensualidades, y reescribe los cargos ya hechos, también de cortes cerrados: la reversión no deshace esas correcciones, que se deshacen editando de nuevo la compra antes de volver a la versión anterior.

Con la categoría de una compra liquidada ya archivada, `PUT /api/v1/compras-plazos/{id}/fecha-asiento` y la edición de importes responden `422 category_archived` si la reactivarían; antes hay que asignarle una categoría activa o quitarla.

### Comprobación previa a la edición de importes

Las compras cuyos cargos y adelantos no suman `mensualidad * (cargadas + adelantadas) + abono parcial`, o cuyo número de cargos no coincide con las mensualidades cargadas, admiten descripción y categoría pero no importes (409). Para contarlas, en solo lectura:

```sql
WITH gastos AS (
    SELECT installment_purchase_id AS compra,
           SUM(amount_cents) AS gastado,
           COUNT(*) FILTER (
               WHERE installment_number IS NOT NULL OR description !~ '^Adelanto (de |por monto: )'
           ) AS cargos
    FROM movements
    WHERE type = 'EXPENSE' AND installment_purchase_id IS NOT NULL
    GROUP BY installment_purchase_id
)
SELECT count(*)
FROM installment_purchases p
LEFT JOIN gastos g ON g.compra = p.id
WHERE (p.active OR p.paid_installments + p.advanced_installments = p.total_installments)
  AND (COALESCE(g.gastado, 0) <> p.monthly_payment_cents * (p.paid_installments + p.advanced_installments)
           + p.partial_paid_cents
       OR COALESCE(g.cargos, 0) <> p.paid_installments);
```

La reversión de `1793789160000-editable-categories` devuelve a «Otro»/«Otros» lo que usaba una propia, sin perder importes ni filas, y guarda categorías y asignaciones en `respaldo_categorias_propias` y `respaldo_categorias_asignadas`. Volver a migrar restaura lo que siga existiendo y siga en «Otro»/«Otros», y borra el respaldo.

Mientras se esté en la versión anterior, los nombres propios siguen en `respaldo_categorias_propias`: su borrado de cuentas no los conoce y no los quita. La siguiente migración no restaura los de cuentas eliminadas. Si no se va a volver a la versión nueva, borra las dos tablas a mano.

## Recordatorios de pago

Avisos solo dentro de la app (`GET /api/v1/notificaciones`), sin correo ni push. Un barrido corre al arrancar el worker y después cada `NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS` (1 h), encola un trabajo `notification.payment-reminders` por usuario activo (lotes de `NOTIFICATIONS_CUTOFF_SCAN_BATCH`) y el worker crea lo que entre en la ventana. El aviso puede tardar hasta una hora.

| Tipo | Cuándo |
| --- | --- |
| `CARD_CUTOFF_REMINDER` | Antes del corte de la tarjeta |
| `CARD_PAYMENT_REMINDER` | Antes de la fecha límite, si falta por pagar |
| `INSTALLMENT_CHARGE_REMINDER` | Antes del cargo de mensualidades en tarjetas sin día de corte |
| `RECURRING_PAYMENT_REMINDER` | Próxima ocurrencia sin confirmar |
| `DEBT_PAYMENT_REMINDER`, `DEBT_COLLECTION_REMINDER` | Deudas con fecha de vencimiento |

Preferencias (`GET|PATCH /api/v1/usuarios/{id}/preferencias`): `reminderLeadDays` (0 a 30, defecto 3) y los interruptores `cardCutOffReminders`, `cardPaymentReminders`, `installmentChargeReminders`, `recurringPaymentReminders` y `debtReminders` (activos por defecto). Las fechas pasadas no avisan y hay como máximo un aviso por usuario, tipo, pago y fecha.

Las deudas admiten `dueDate` opcional al registrarse (`POST /api/v1/deudas-personales` y `/deudas-hogar`, hoy o posterior) y `PATCH …/{id}/vencimiento` con `{"dueDate": "AAAA-MM-DD"}` o `null` (acreedor; en el hogar, también un gestor).

`NOTIFICATIONS_CUTOFF_LEAD_DAYS` se retiró: la antelación es de cada usuario y la variable ya no se lee.

Barrido manual, con Redis y `PERSISTENCE_DRIVER=postgres`: `npm run notifications:reminders` (compilado, `node dist/infrastructure/notifications/cli/reminders.js`). Imprime `{"found":…,"enqueued":…,"duplicates":…,"failed":…}`.

Si un trabajo agota sus intentos se registra `payment_reminder_skipped` con `reason: "attempts_exhausted"` y se da por terminado, para que el siguiente barrido vuelva a revisar al usuario; no queda en la cola de fallidos.

La migración `1793789100000-payment-reminders` añade la fecha de vencimiento a las notificaciones y a las deudas y dos tipos de evento (`personal_debt.due_date_changed`, `household_debt.due_date_changed`). Revertirla borra los recordatorios emitidos, esos eventos, las filas de `audit_logs` de ambos tipos (desactiva un momento los disparadores que la hacen inmutable) y las fechas de las deudas. Publicar backend y frontend a la vez.

## Limpieza de datos

La API borra los datos técnicos caducados al arrancar y cada 6 horas, en segundo plano, por lotes de 500 y hasta 20 por categoría en cada pasada. `DATA_RETENTION_ENABLED=false` apaga la limpieza automática (el defecto es `true`).

| Categoría          | Qué borra                              | Antigüedad             |
| ------------------ | -------------------------------------- | ---------------------- |
| `sessions`         | Sesiones de refresco vencidas          | desde el vencimiento   |
| `account_tokens`   | Enlaces y códigos de correo vencidos   | desde el vencimiento   |
| `expense_requests` | Claves de idempotencia de gastos       | 30 días                |
| `household_invitations` | Invitaciones a hogares vencidas, usadas o no | desde el vencimiento |
| `dead_letters`     | Cola muerta y su trabajo fallido       | 30 días desde el fallo |

No se borra nada más: ni datos de los usuarios (finanzas, hogares, notificaciones, comentarios, solicitudes de soporte) ni ninguna fila de la bitácora o de `eventos_dominio`. Borrar no encoge la base: PostgreSQL reutiliza el espacio tras el autovacuum.

Cada pasada deja una línea `data_retention_swept` con los borrados por categoría y el tamaño de la base; una categoría que falle deja `data_retention_failed` y no detiene las demás. Si la API está suspendida no corre nada hasta que despierta.

Pasada manual y simulacro opcional (usa `.env`; requiere PostgreSQL con las migraciones aplicadas y, para la cola muerta, `REDIS_URL`):

```bash
npm run data:purge -- --dry-run   # solo cuenta filas y mide tablas, no borra
npm run data:purge                # borra
```

`sessions:purge` se conserva. Si se escribe `npm run data:purge --dry-run` sin `--`, npm se queda la opción; el comando lo detecta y también simula.

## Administrador del sistema y hogares

El rol global `SYSTEM_ADMIN` gestiona cuentas y bitácora. No da acceso a ningún hogar: para eso hay que ser miembro, con el rol del hogar (`GROUP_ADMIN`, `MEMBER` o `READER`).

No hay ruta HTTP, variable de entorno ni arranque que conceda el primer rol. Se usa la consola, solo con PostgreSQL y las migraciones al día:

```bash
npm run admin -- grant <correo> [--confirm]
npm run admin -- orphan-households
npm run admin -- assign-group-admin <groupId> <userId> [--confirm]
```

Dentro del contenedor: `node dist/infrastructure/admin/cli/admin.js`. Sin `--confirm` solo muestra la base de destino y lo que haría. `grant` exige una cuenta activa con el correo confirmado y queda en la bitácora como `user.role_changed` con `source: "cli"`. `orphan-households` lista los hogares sin ningún administrador activo (cuenta no eliminada y rol global distinto de `READER`); `assign-group-admin` nombra a un miembro de uno de ellos y rehúsa si el hogar ya tiene. Salida: 0 correcto, 1 rechazo o fallo, 2 uso.

Contra producción: desde la máquina del operador, con `PERSISTENCE_DRIVER=postgres` y `DATABASE_URL` de producción en el entorno (tiene precedencia sobre `.env`) y el certificado de la base en `sslrootcert`. No escribas la URL en un archivo versionado ni la dejes en el historial de la shell. Revisa el host y la base del simulacro antes de añadir `--confirm`.

Al desplegar el renombrado `HOUSEHOLD_ADMIN` a `SYSTEM_ADMIN` (migración `system-admin-role`): la versión anterior no reconoce el valor nuevo, así que no convivan las dos. Para volver atrás, revierte la migración antes de arrancar la versión anterior. Ejecuta `orphan-households` después de migrar. La bitácora y los eventos anteriores conservan el valor antiguo: son de solo anexado.

## Eliminación de cuentas

La cuenta se elimina desde `POST /api/v1/auth/account-deletion` (la propia) o `DELETE /api/v1/usuarios/{id}` (un administrador del sistema). Es irreversible: no hay papelera.

- Un respaldo anterior al borrado todavía contiene los datos. Después de restaurarlo, repite cada eliminación posterior a su fecha con `DELETE /api/v1/usuarios/{id}`; los ids están en la bitácora con la acción `auth.account_deleted`, así que expórtalos antes de restaurar.
- Publica a la vez el backend y el frontend: los miembros de un hogar pueden llegar con `email: null` y `deleted: true`.
- Revertir la migración `account-deletion` no recupera nada de lo borrado.

## Novedades

Las escribe el administrador del sistema desde Administración (`/api/v1/novedades/gestion`) y cada cuenta las ve una vez al entrar y en su historial. No salen solas con un despliegue.

- Publica la nota de una entrega después de desplegar el backend y el frontend, para no anunciar algo que todavía no está.
- Para la 2.0: créala con la fecha del despliegue, déjala con aviso y publícala desde Administración.
- El aviso solo se puede cambiar antes de la primera publicación. Corregir, retirar o republicar no vuelve a avisar.
- Además del modal, cada entrada con aviso llega a la campana de las cuentas creadas antes de publicarla; se crea cuando la cuenta consulta sus notificaciones. Retirar la entrada oculta el aviso y borrar el borrador lo elimina.
- Si la creación del aviso falla, la bandeja responde igual, queda el log `release_note_notification_failed` y la siguiente consulta lo reintenta.
- Revertir la migración `release-note-notifications` borra esos avisos.
- La migración `load-release-notes-history` carga las entradas anteriores ya publicadas y sin aviso; revertirla las borra, aunque se hayan corregido.
- La limpieza de datos no borra novedades.

## Verificar

Cada comando tiene un criterio de éxito. Los que usan servicios exigen `npm run db:up && npm run redis:up`; las suites con base real no se ejecutan a la vez entre sí: `test:integration` ya reparte sus archivos en paralelo con una base por archivo, y `test:e2e` usa la base compartida.

| Comando                                                    | Qué comprueba                                                                            | Éxito                                                            |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `./init.sh`                                                | Typecheck, lint, build, unit, capas, timing y smoke de flujos legados                         | Salida 0; con `RUN_INTEGRATION=1` añade integration y e2e        |
| `npm run verify:quick`                                     | Verificación rápida diaria sin servicios: tipos, lint y formato de lo cambiado, capas, pruebas unitarias afectadas y muestra de la matriz de acceso (`BOLA_SAMPLE=family`). No sustituye a `./init.sh` ni a CI | Salida 0 |
| `npm run format:check`                                     | Formato con Prettier                                                                     | Salida 0                                                         |
| `npm test`                                                 | Capa unit                                                                                | 0 fallos                                                         |
| `npm run test:timing`                                      | Umbrales absolutos de tiempo (RNF02)                                                     | 0 fallos                                                         |
| `npm run test:integration`                                 | PostgreSQL y Redis reales; archivos en paralelo con una base por archivo (`TEST_CONCURRENCY`, por defecto `min(6, CPU/2)`) y, a la vez, el grupo serial de `tests/layer-manifest.json` (Redis, procesos hijos, base compartida); `test:layers` y el runner rechazan un archivo paralelo que toque esos recursos | 0 fallos, sin `SKIPPED` con `REQUIRE_SERVICES=1`                 |
| `npm run test:integration:serial`                           | La misma capa completa en serie sobre una sola base (respaldo y bisección)               | 0 fallos                                                         |
| `npm run test:e2e`                                         | Servidor real de punta a punta                                                           | 0 fallos                                                         |
| `npm run test:all`                                         | Unit, timing, integration y e2e                                                          | Salida 0                                                         |
| `npm run test:order`                                       | Unit en orden inverso y serial                                                           | Mismo número de pruebas, 0 fallos                                |
| `npm run test:layers`                                      | Guardia de capas e inventario sin duplicados                                             | Salida 0                                                         |
| `npm run test:coverage`                                    | Cobertura de la capa unit                                                                | Salida 0: líneas, sentencias, funciones y ramas de 80 % o más    |
| `npm run test:coverage:full`                               | Cobertura de unit, integration y e2e fusionadas (unos 10 min)                            | Salida 0 con las mismas cuatro métricas de 80 % o más            |
| `npm run smoke:realtime`                                   | Canal WebSocket contra el servidor levantado: handshake, `expense.created`, `balance.changed` y aislamiento | Salida 0 |
| `npm run perf:k6`                                          | Carga sostenida y pico con k6                                                            | Umbrales `p(95)<200` y `http_req_failed<0.01` aprobados          |
| `npm run verify:final`                                     | Cierre reproducible: init con servicios, formato, cobertura unit, smoke propio y compose   | Salida 0                                                         |

Detalle de las capas en [Pruebas por capas](../_old_README.md#pruebas-por-capas), de la cobertura en [Cobertura](../_old_README.md#cobertura), del cierre en [Verificación final](../_old_README.md#verificación-final) y de CI en [Integración continua](../_old_README.md#integración-continua).

### Última medición de cobertura

Tomada de `coverage/coverage-summary.json`, artefacto del job `coverage` del CI el 5 dic 2026 (commit `2f98b10`): unit con `npm run test:coverage` (4 492 pruebas). La columna completa (`npm run test:coverage:full`) es de la última medición, el 3 dic 2026 (commit `f8b6694`: 3 860 unit, 862 de integration y 44 de e2e, 26 min 4 s), y no se repitió con las features posteriores. Se vuelve a rellenar desde ese archivo tras cada remedición, no de memoria.

| Métrica    | Unit (5 dic) | Completa, 3 dic (unit + integration + e2e) | Umbral |
| ---------- | ------------ | ------------------------------------------ | ------ |
| Líneas     | 87,93 %      | 96,68 %                                    | 80 %   |
| Sentencias | 87,93 %      | 96,68 %                                    | 80 %   |
| Funciones  | 89,42 %      | 98,35 %                                    | 80 %   |
| Ramas      | 96,19 %      | 96,85 %                                    | 80 %   |

### Verificación final de la versión 1.0.0

Corrida del 5 dic 2026 sobre el commit `2f98b10`, en serie; `npm test`, `test:layers`, `test:timing`, los smokes y k6 se ejecutaron en local y la integración, el e2e y la cobertura salen del CI de `dev` (PostgreSQL y Redis reales). `verify:final` no incluye k6 ni `test:coverage:full`.

| Paso                                                                  | Resultado                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `npm test`, `test:layers`, `test:timing`                              | 4 492 (14 de ellas de capas; 8 min 23 s), 14 y 11 en verde, sin omitidas  |
| `test:integration` y `test:e2e` (CI)                                  | 970 (22 min 14 s) y 70 (1 min 14 s) en verde                              |
| `npm run smoke:realtime`, en memoria                                  | 14/14                                                                     |
| `npm run perf:k6` sobre el compose completo (`K6_SCENARIO=all`)       | 122 603 peticiones, p(95) 12,34 ms, 0 fallidas, 0 respuestas 5xx, Cache Hit Ratio 85,05 %; reporte en `perf/reports/k6/final.md` |
| `K6_SCENARIO=spike` con Redis detenido                                | 19 126 peticiones, p(95) 8,6 ms, 0 respuestas 5xx, caché en memoria; reporte en `perf/reports/k6/spike-redis-down.md` |

## Pendiente de documentar

Nada pendiente: la versión `1.0.0` (etiqueta `v1.0.0-final`) está documentada y su historial está en [CHANGELOG.md](../CHANGELOG.md). Lo que se añada después se lista aquí hasta que se documente.
