# Zaldeo: finanzas personales y compartidas

[![CI](https://github.com/suspecttaco/zephyrus_backend/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/suspecttaco/zephyrus_backend/actions/workflows/ci.yml)

**Un solo lugar para tus cuentas, tus tarjetas y los gastos de la casa.** Sistema de gestión de finanzas personales y compartidas para familias y compañeros de vivienda: reemplaza la hoja de cálculo con la que hoy se llevan las cuentas, los pagos a meses y quién le debe a quién.

## Qué resuelve

- **Tu dinero, tuyo.** Cuentas de débito, crédito y efectivo, con ingresos, egresos y transferencias. Lo personal es privado: ningún miembro del hogar ve tus cuentas.
- **Tus tarjetas, claras.** Fecha de corte, días para pagar, crédito disponible y aviso antes de que venza el pago.
- **Compras a meses como en tu banco.** El total consume el límite de la tarjeta, cada mensualidad se carga sola al abrir el ciclo (la primera al registrar la compra) y puedes adelantar pagos por monto libre. También puedes indicar o corregir la fecha de asiento de la compra cuando el banco la procesa tarde, con aviso si cambia un corte ya cerrado o pagado.
- **La casa, sin discusiones.** Gastos repartidos por partes iguales, porcentajes, partes o montos exactos, con saldos entre miembros y el plan mínimo de pagos.
- **Deudas con nombre y apellido.** Marca una compra como deuda de una persona concreta, sin repartirla entre todos. El deudor la ve, puede disputarla y el acreedor registra los cobros.
- **Tu parte, desglosada.** Al entrar a un hogar ves cuánto debes y cuánto te deben, por persona y por origen: gasto, lista de compras, servicios, deuda, préstamo o pago.
- **Más allá del gasto diario.** Préstamos entre miembros, inversiones del hogar con aportes y rendimientos, listas de compras y presupuestos por categoría con aviso al excederse.
- **Contactos y deudas personales.** Lleva lo que te deben personas que no usan la plataforma, con cobros que entran como ingreso a tu cuenta.
- **Todos tus movimientos y cada ciclo de tu tarjeta.** Un solo listado de las cuentas que elijas (la transferencia sale una vez, con el nombre de las dos cuentas) y, por tarjeta, la vista de un ciclo de corte con lo ya cargado, las mensualidades y los pagos recurrentes que aún vienen y el total que cobrará el estado de cuenta.
- **Pagos recurrentes.** Recordatorios de tus pagos periódicos con calendario; confirmas cada uno cuando pagas y ves si el banco aún lo tiene «en proceso» y a qué corte de la tarjeta cuenta.
- **Preferencias.** Moneda, tema, idioma regional y paleta de colores guardados por usuario, solo de presentación: no convierten montos.
- **Zona horaria por usuario.** Cada usuario elige su zona IANA (`timeZone`, `America/Mexico_City` por defecto) y con ella se calculan el día de hoy, los cortes y ciclos de tarjeta, las fechas límite de pago, las mensualidades, los pagos recurrentes y vencidos, el mes del tablero y de los reportes y las exportaciones. Una compra a las 23:30 locales cuenta como de ese día aunque en otra zona ya sea el siguiente.
- **Reportes.** Resumen mensual por categoría, cuenta y persona; balance, distribución del gasto, gasto contra presupuesto y exportación a Excel, PDF y CSV. El balance y la distribución propios se consultan también sin hogar (`/api/v1/reportes/personal`).
- **En vivo.** Los gastos nuevos y los cambios de balance llegan por WebSocket solo a los miembros del hogar correspondiente.

## Un vistazo

```bash
BASE=http://localhost:3000/api/v1

# Te registras y obtienes un token
curl -s -X POST $BASE/auth/register -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"Clave1234","name":"Ana"}'

# Creas un hogar y repartes una cena entre tres
curl -s -X POST $BASE/grupohogares -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Casa"}'
curl -s -X POST $BASE/gastos/repartir -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"groupId":"<hogar>","categoryId":"<categoria>","description":"Cena","amountInCents":9000,
       "splitType":"equal","participants":[{"userId":"<ana>"},{"userId":"<beto>"},{"userId":"<carla>"}]}'

# Ves tu parte del hogar, desglosada
curl -s $BASE/grupos/<hogar>/mi-parte -H "authorization: Bearer $TOKEN"

# Todos tus movimientos, o solo los de dos cuentas (50 por página, hasta 200)
curl -s "$BASE/movimientos?accountIds=<debito>,<tarjeta>&limit=50" -H "authorization: Bearer $TOKEN"

# Buscar por descripción (sin distinguir mayúsculas) y pedir los totales del filtro
curl -s "$BASE/movimientos?q=super&includeTotals=true&from=2026-12-01T00:00:00Z&to=2027-01-01T00:00:00Z&limit=1" -H "authorization: Bearer $TOKEN"

# El ciclo de corte en curso de una tarjeta y el siguiente, con proyecciones y total
curl -s $BASE/cuentas/<tarjeta>/ciclos -H "authorization: Bearer $TOKEN"
curl -s "$BASE/cuentas/<tarjeta>/ciclos?cutOffDate=2027-01-15" -H "authorization: Bearer $TOKEN"
```

En categorías (`q` en `GET /categoriagastos` y el catálogo público `GET /items`) y en contactos (`buscar` en `GET /contactos`, por nombre o correo) la búsqueda tampoco distingue mayúsculas ni acentos: `q=alimentacion` encuentra "Alimentación". La ñ sigue siendo distinta de la n.

`GET /movimientos` pagina por offset con total (`page` y `limit`, hasta 200) y ordena siempre de forma estable; el offset se acota a 20 000 filas y se recorre más historia con `from` y `to`. Una transferencia sale una sola vez, con `accountName` y `destinationAccountName`, aunque aparece en la lista de las dos cuentas de `GET /cuentas/{id}/movimientos`. `GET /cuentas/{id}/ciclos` solo aplica a tarjetas con día de corte: el ciclo se identifica por su fecha de corte (por omisión, el actual), trae los movimientos reales paginados, `projected` con las mensualidades futuras y los pagos recurrentes sin confirmar, `totals` con `cycleTotalInCents` (cargos más proyectados) y `previous` y `next` para navegar (24 ciclos atrás, 12 adelante). Un pago que el banco asienta después del corte, como el del 12 que se asienta el 16 con corte el 15, aparece como real en el ciclo del 15 del mes siguiente y no como proyectado.

`GET /tablero` junta lo anterior en una sola llamada de solo lectura: tus cuentas (la fórmula del balance personal), lo que debes este mes y lo que te deben, movimientos recientes y próximos pagos ordenados por fecha. El total del mes suma, por tarjeta, su saldo cargado completo (lo que falta por pagar del último estado de cuenta cerrado, aunque venza el mes siguiente, más lo gastado después del corte), más lo que debes en tus hogares; las personas (co-miembros y contactos, sin fusionar) son otro corte de los mismos importes y no se suman, y entre hogares no se compensa, así que cada cifra coincide con `/grupos/{id}/mi-parte`. Por ejemplo, con una tarjeta que debe 300 000 centavos de un estado que vence el 4 de enero y 50 000 gastados después del corte, un hogar donde debes 80 000 y un contacto que te debe 110 000, `owes.month.totalInCents` es 430 000 y `owed.totalInCents` 110 000. Las deudas de hogar y préstamos no tienen fecha límite y salen al final de `upcoming`. Un nombre solo aparece si esa persona sigue en un hogar donde hay saldo contigo y nunca se devuelve su correo; los parámetros son `recentLimit` (1 a 50) y `upcomingDays` (1 a 90).

Lo que se debe pagar ahora de una tarjeta es el monto de su último estado de cuenta cerrado, y lo gastado después del corte se da aparte: `GET /cuentas/cortes` y las tarjetas del tablero traen `statementCutOffDate`, `statementDueDate`, `daysUntilStatementDue`, `statementBalanceInCents` (saldo al corte), `statementPaidInCents` (pagado después del corte con transferencias a la tarjeta; un ingreso o reembolso no cuenta como pago), `payableInCents` (lo que falta por pagar de ese estado) y `unbilledInCents` (lo cargado después del corte, que se paga con el estado siguiente). Por ejemplo, una tarjeta con corte el 6 que cerró en cero y acumula 182 483 centavos de cargos posteriores muestra `payableInCents` 0 y `unbilledInCents` 182 483, y no genera un pago de tarjeta con vencimiento el 26; el saldo completo y la reserva de compras a plazos siguen en `usedCreditInCents` y `totalDebtInCents`. Los campos son `null` en tarjetas sin día de corte, y `GET /cuentas/{id}/ciclos` agrega los mismos montos al ciclo cerrado más reciente.

Lo propio frente a lo que te deben dentro de la deuda de una cuenta: `GET /cuentas/{id}/resumen`, `GET /cuentas/{id}/ciclos` y `GET /tablero` (tarjetas de `owes.cards` y elementos de `accounts.items`) agregan `owedToMeInCents` (lo que otras personas aún te deben de tus deudas personales `ACTIVE` ligadas a la cuenta: gastos, compras a plazos y préstamos de efectivo, lo pendiente hoy; las liquidadas, canceladas, de otra cuenta, de otro usuario o de hogar no cuentan) y `ownShareInCents` (solo en tarjetas: `max(0, totalDebtInCents - owedToMeInCents)`; `null` en débito y efectivo, donde solo se ven el saldo y lo por cobrar por separado). Son informativas: no cambian ninguna cifra existente ni se suman a `owed.*`. En `/ciclos`, `totals` suma `owedFromChargesInCents` (por cada cargo real, lo que resta de las deudas ligadas a él o a su mensualidad, sin pasar del cargo) y `owedFromProjectedInCents` (cuota de cada mensualidad por cargar), cada elemento de `projected` trae su `owedToMeInCents`, y `ownShareInCents` es `max(0, cycleTotalInCents - owedToMeInCents)` en ciclos `CURRENT` y `FUTURE`; un ciclo `CLOSED` no lleva parte propia (`null`) y su `owedToMeInCents` es «Aun te deben de este ciclo» (lo pendiente hoy). Por ejemplo, una tarjeta con saldo 350 000 y 160 000 de compras a plazos (deuda total 510 000), donde un contacto te debe 100 000 de un gasto y otro 120 000 de la compra, trae `owedToMeInCents` 220 000 y `ownShareInCents` 290 000. El tablero no calcula la barra de uso de crédito ni totales globales: el frontend segmenta cada barra con las cifras por tarjeta y cuenta (acotando por el numerador de cada barra) y suma la cabecera; «Mis cuentas» reutiliza `accounts.items`. Cada endpoint lee las deudas una sola vez, sin instantánea transaccional.

`q` busca esa subcadena de forma literal en la descripción (1 a 100 caracteres; no distingue mayúsculas ni acentos, aunque la ñ sigue siendo distinta de la n; `%`, `_` y `\` valen como texto) y se combina con AND con los demás filtros, tanto en `GET /movimientos` como en `GET /cuentas/{id}/movimientos`. Con `includeTotals=true` la respuesta agrega `totals` (`incomeInCents`, `expenseInCents`, `transferInCents`, `netInCents` y los conteos de cada tipo) de todos los movimientos del filtro, no solo de la página: por ejemplo `q=super` con dos gastos de 25 000 y 9 900 centavos da `expenseInCents: 34900`, `netInCents: -34900` y `total: 2`. Una transferencia cuenta una vez y sin dirección; `total` es la suma de los tres conteos.

Los montos viajan en centavos enteros, sin decimales flotantes. Los errores siempre llegan con el mismo formato `{ "error": { "code", "message", "details" } }`. El saldo insuficiente responde `409` con `insufficient_funds` y un cargo que supera el límite de una tarjeta, `409` con `credit_limit_exceeded`; ambos traen `details[0]` con `field: "amountInCents"` y `availableInCents` (el saldo o el crédito libre del propio dueño en el paso que falla). Las combinaciones inválidas de una transferencia responden `400 invalid_request` con `details` por campo (`destinationAccountId` o `category`). `conflict` queda para estado, duplicado y concurrencia; quien ramificaba por `code === "conflict"` en estos casos debe leer los códigos nuevos (el status no cambia).

## Cómo está hecho

Backend en **Node.js y TypeScript estricto** con **Clean Architecture** en cuatro capas: el dominio no conoce Express ni la base de datos, los casos de uso hablan con interfaces de repositorio y las operaciones compuestas corren en transacciones atómicas.

```mermaid
flowchart LR
    Cliente["Cliente<br/>HTTP y WebSocket"] --> API["API Express<br/>validación Zod, JWT, RBAC"]
    API --> Casos["Casos de uso"]
    Casos --> Repos["Repositorios<br/>memoria o PostgreSQL"]
    Casos --> Redis[("Redis<br/>caché, cola, límites")]
    Worker["Worker BullMQ<br/>avisos y cargos automáticos"] --> Redis
    Worker --> Repos
    Repos --> PG[("PostgreSQL<br/>migraciones versionadas")]
```

| Área        | Tecnología                                                                        |
| ----------- | --------------------------------------------------------------------------------- |
| API         | Express, Zod, OpenAPI interactivo en `/api/docs`, colección de Postman            |
| Datos       | PostgreSQL con TypeORM y migraciones reversibles; modo en memoria para desarrollo |
| Rendimiento | Caché de lectura en Redis (la API sigue respondiendo si Redis cae), cola BullMQ   |
| Seguridad   | JWT, contraseñas con bcrypt, roles por hogar, límite de intentos de login, Helmet |
| Tiempo real | WebSocket con autenticación previa al `Upgrade` y eventos aislados por hogar      |
| Calidad     | `node:test`, cobertura con c8, pruebas ofensivas de acceso entre usuarios, k6     |
| Operación   | Docker multietapa con usuario sin privilegios, Compose con healthchecks, CI       |

La privacidad es parte del diseño: un recurso ajeno responde igual que uno inexistente, el detalle de una deuda lo ven solo sus partes y los administradores del hogar, el administrador del sistema no entra en hogares de los que no es miembro, y una matriz automática recorre cada ruta con seis actores distintos para comprobarlo.

## Calidad

Cifras de la versión `1.0.0`, medidas el 5 de diciembre de 2026 (detalle en la [guía de operación](docs/operacion.md)):

| Verificación                                             | Resultado                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------ |
| Pruebas unitarias                                        | 4 492 en verde, cobertura de 87,93 % de líneas (umbral 80 %) |
| Pruebas de integración y de extremo a extremo            | 970 y 70 en verde, con PostgreSQL y Redis reales             |
| Smoke de tiempo real                                     | 14 de 14 comprobaciones                                      |
| Carga sostenida con 100 usuarios virtuales y pico de 250 | p(95) de 12,34 ms, 0 peticiones fallidas, 0 errores 5xx      |
| Pico con Redis detenido                                  | p(95) de 8,6 ms y 0 errores 5xx: la API sigue respondiendo   |

## Empezar

Requisitos: Node.js 26 y npm. Docker solo si quieres PostgreSQL y Redis.

```bash
npm ci
cp .env.example .env
npm run dev          # API en http://localhost:3000, datos en memoria
curl http://localhost:3000/api/v1/health
```

Con PostgreSQL y Redis reales, o todo en contenedores:

```bash
npm run db:up && npm run redis:up
# en .env: PERSISTENCE_DRIVER=postgres
npm run db:migrate && npm run db:seed && npm run dev
npm run worker       # en otra terminal: avisos y cargos automáticos

npm run docker:up    # alternativa: API, worker, PostgreSQL y Redis en contenedores
```

La documentación interactiva queda en `http://localhost:3000/api/docs`. Para correr las pruebas: `npm run verify:quick` (verificación rápida sobre lo cambiado, sin servicios), `npm test` (unitarias) y `npm run test:integration` (necesita los servicios; reparte los archivos en paralelo, cada uno con su base). La corrida completa en serie es `npm run test:integration:serial`; el cierre es `./init.sh` y `npm run verify:final`. `npm run db:test:prune` lista (sin `--yes`) o borra (con `--yes`) las bases por archivo huérfanas.

## Correos de cuenta

El registro envía un enlace de verificación y hay recuperación y cambio de contraseña. Con envío activo, cambiar la contraseña o el correo exige además un código de 6 dígitos enviado al correo actual (`POST /auth/change-code`) y tener el correo confirmado. Por omisión (`MAIL_DRIVER=none`) no se envía nada; en desarrollo `console` o `file` muestran el enlace y en producción se usa `gmail`, con `APP_PUBLIC_URL` apuntando al frontend.

| Ruta                                           | Sesión | Respuesta                            |
| ---------------------------------------------- | ------ | ------------------------------------ |
| `POST /api/v1/auth/email-verification`         | sí     | `202`; `429` con `Retry-After`       |
| `POST /api/v1/auth/email-verification/confirm` | no     | `204`; `422`, `429`                  |
| `POST /api/v1/auth/password-recovery`          | no     | `202` exista o no la cuenta; `429`   |
| `POST /api/v1/auth/password-recovery/confirm`  | no     | `204`; `422`, `429`                  |
| `POST /api/v1/auth/password`                   | sí     | `200` con sesión nueva; `422`, `429` |
| `POST /api/v1/auth/change-code`                | sí     | `202`, `204`; `422`, `429`           |
| `GET /api/v1/auth/account-deletion`            | sí     | `200` con lo que impide y lo abierto |
| `POST /api/v1/auth/account-deletion`           | sí     | `204`; `409`, `422`, `429`           |

Eliminar la cuenta es irreversible: borra los datos privados, anonimiza el historial compartido como «Usuario eliminado», cierra las sesiones y libera el correo. Pide la contraseña actual y, con envío activo, un código (`purpose delete_account`). Responde `409` si es el único administrador del sistema o de un hogar compartido. Un administrador puede hacer lo mismo sobre otra cuenta con `DELETE /api/v1/usuarios/{id}`.

Variables: `MAIL_DRIVER`, `MAIL_OUTBOX_DIR`, `APP_PUBLIC_URL`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `MAIL_FROM_ADDRESS`, `MAIL_FROM_NAME`, `MAIL_DAILY_CAP`, `ACCOUNT_EMAIL_RATE_LIMIT_MAX` y `ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX` (descritas en `.env.example`). La configuración de Gmail y el orden de despliegue están en la [guía de operación](docs/operacion.md#correos-de-cuenta).

Si alguien pierde el acceso a su correo o a su contraseña, el administrador del sistema puede ayudarle sin ver ni fijar credenciales: le envía un enlace de contraseña o solicita un cambio de correo que la persona confirma desde la dirección nueva y que el correo anterior puede cancelar durante 24 horas.

| Ruta                                                   | Sesión | Respuestas                               |
| ------------------------------------------------------ | ------ | ---------------------------------------- |
| `GET /api/v1/soporte/usuarios/{id}`                    | admin  | `200`; `404`                             |
| `POST /api/v1/soporte/usuarios/{id}/enlace-contrasena` | admin  | `202`; `403`, `404`, `422`, `429`        |
| `POST /api/v1/soporte/usuarios/{id}/cambio-correo`     | admin  | `201`; `403`, `404`, `409`, `422`, `429` |
| `GET /api/v1/soporte/solicitudes`                      | admin  | `200`                                    |
| `DELETE /api/v1/soporte/solicitudes/{id}`              | admin  | `204`; `404`, `409`                      |
| `POST /api/v1/auth/email-change/confirm`               | no     | `200`; `409`, `422`, `429`               |
| `POST /api/v1/auth/email-change/cancel`                | no     | `204`; `422`, `429`                      |
| `GET /api/v1/auth/email-change`                        | sí     | `200` con la solicitud abierta o `null`  |
| `DELETE /api/v1/auth/email-change`                     | sí     | `204`; `404`                             |

## Entrar con Google

Con `GOOGLE_AUTH_CLIENT_ID` y `GOOGLE_AUTH_CLIENT_SECRET` (y `APP_PUBLIC_URL`) se puede entrar y registrarse con Google, con redirección por el backend: sin scripts de Google y sin que el secreto ni los tokens salgan del servidor. Las cuentas creadas así no tienen contraseña hasta que la crean; las acciones delicadas se confirman con el código del correo.

| Ruta                               | Sesión | Respuesta                                                    |
| ---------------------------------- | ------ | ------------------------------------------------------------ |
| `GET /api/v1/auth/providers`       | no     | `200` con `{ google }`                                       |
| `GET /api/v1/auth/google/start`    | no     | `303` a Google; `404` sin configurar                         |
| `GET /api/v1/auth/google/callback` | no     | `303` a `/acceso/google` o `/perfil`; `404` sin configurar   |
| `GET /api/v1/auth/methods`         | sí     | `200` con `{ hasPassword, codeRequired, google }`            |
| `POST /api/v1/auth/google/link`    | sí     | `200` con `{ authorizationUrl }`; `404`, `409`, `422`, `429` |
| `POST /api/v1/auth/google/unlink`  | sí     | `204`; `422`, `429`                                          |

En local, `npm run google:fake` levanta un doble de Google y `GOOGLE_AUTH_ISSUER_URL` apunta la API hacia él. La configuración de Google Cloud, el despliegue, `TRUST_PROXY`, el cambio de dominio y la marcha atrás están en la [guía de operación](docs/operacion.md#entrar-con-google).

## Documentación

- [Guía de operación](docs/operacion.md): instalar, levantar, operar y verificar, con el criterio de éxito de cada paso.
- [Referencia técnica completa](_old_README.md): variables de entorno, rutas con sus códigos de respuesta, reglas de negocio, eventos, bitácora de auditoría, caché, cola, tiempo real y operación.
- [Arquitectura](docs/architecture.md) y [convenciones](docs/conventions.md).
- [Historial de cambios](CHANGELOG.md).
- Colección de Postman en `postman/sgfpc.postman_collection.json`.
