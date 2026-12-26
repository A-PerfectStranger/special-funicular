# Retiro seguro de estudiantes

Monorepo **Django + PostgreSQL + Expo SDK 56** para gestionar el retiro escolar presencial mediante QR diferido, verificación presencial en puerta, evidencia inmutable (WORM/KMS) y avisos genéricos a familias. El cuidador presenta QR y cédula física; no tiene cuenta ni aplicación. No incluye GPS ni reconocimiento facial.

## Estructura del repositorio

| Ruta | Contenido |
| --- | --- |
| `apps/backend/` | Backend modular Django (`/v1` API, portal web con Django templates/BFF, workers de archivo y notificaciones). |
| `apps/mobile/` | App Android/iOS en React Native + Expo SDK 56 con navegación multipantalla para `PADRE` y `GUARDIA`. |
| `tests/contracts/openapi.yaml` | Contrato OpenAPI versionado de la API `/v1`. |
| `tests/` | Pruebas unitarias, contratos, integración con PostgreSQL/RLS real y regresión Chromium. |
| `infra/aws/` | Plantillas CloudFormation de staging y producción (VPC, RDS, ECS, Cognito MFA, S3 WORM, KMS, SNS). |
| `infra/environments/` | Configuración pública de entornos (`staging.json`, `production.json`) y política de retención (`retention.json`). |
| `infra/local/` | Inicialización SQL local con roles aislados (solo desarrollo). |
| `scripts/` | Utilidades de migración, despliegue OIDC, publicación privada de APK, carga AT08 y datos sintéticos. |
| `docs/runbooks/operations.md` | Guía operativa: CI/CD, operaciones privadas auditadas, AWS, APK y recuperación. |
| `vendor/deepmerge/` | Parche de seguridad local auditado para `GHSA-gcqx-w48m-w2h4`. |

## Arquitectura y principios clave

- **Cuatro roles exclusivos**: `PADRE` (móvil: principal gestiona cuidadores/autorizaciones/QR; secundario solo consulta), `GUARDIA` (móvil: escaneo y verificación presencial por sede), `ADMIN_ESCUELA` (web: consulta de salidas de su escuela) y `ADMIN_SISTEMA` (web: consulta de accesos escolares, sin datos de menores).
- **Identidad y sesiones**: OIDC Authorization Code + PKCE S256 (móvil) / BFF con cookies `HttpOnly`/`Secure`/`SameSite` y CSRF (web), MFA TOTP obligatorio, access token máximo 5 min, inactividad 5 min (guardia) / 15 min (padre/web) y validación en línea (sin modo offline ni permisos por caché).
- **PostgreSQL y aislamiento**: PostgreSQL 17 con `RLS` habilitada y forzada (`ENABLE/FORCE`), cuentas SQL separadas (`retiro_runtime`, `retiro_school_read`, `retiro_system_read`, `retiro_importer`, `retiro_archiver`, `retiro_notifier`, `retiro_migrator`). El runtime no tiene propiedad de tablas, `SUPERUSER`, `BYPASSRLS` ni DDL.
- **QR diferido y evidencia inmutable**: Token opaco de 256 bits (solo se almacena SHA-256), emisión hasta 24 h antes y vigencia máxima 15 min dentro de la ventana escolar. Confirmar exige 3 comprobaciones físicas, consume el token en transacción atómica, archiva el evento append-only en S3 Object Lock (`COMPLIANCE`) con manifiestos firmados por KMS (`<= 5 s`) y concede permiso visible en línea por `30 s`. Las correcciones añaden eventos vinculados; nunca se edita ni borra evidencia.
- **Avisos genéricos**: Worker aislado por Expo Push (tickets y recibos autenticados, sin callback público). Solo se dispara tras reporte físico `DELIVERED` protegido en archivo, sin datos del menor y sin afirmar recepción/lectura.

## Requisitos y arranque local

Requisitos: **Python 3.12**, **uv 0.13.5**, **Node 24.22.1 / npm 11.9.0**, **Docker Engine con Compose**, **OpenSSL 3** y cabeceras `libjpeg-dev` (para la compilación fijada de Pillow). No usar SQLite como sustituto de PostgreSQL.

```bash
cp .env.example .env
make install
make db
make migrate
make check
make run
```

App móvil en otra terminal:

```bash
npm run mobile:start
# Emulador Android:
EXPO_PUBLIC_API_URL=http://10.0.2.2:8000 npm run mobile:start
```

La base local escucha solo en `127.0.0.1:5432` con roles restringidos definidos en `infra/local/`. Nunca colocar secretos en `EXPO_PUBLIC_*`.

## Comandos principales

| Comando | Propósito |
| --- | --- |
| `make install` | Instala dependencias Python (`uv.lock`) y npm (`package-lock.json`). |
| `make db` / `make migrate` | Levanta PostgreSQL 17 local con roles separados y ejecuta migraciones con lock. |
| `make lint` | Ruff (lint + formato), `cfn-lint` y ESLint móvil. |
| `make typecheck` | `mypy` estricto (`apps/backend`, `scripts`) y `tsc --noEmit`. |
| `make test` | Suite pytest sobre PostgreSQL real, pruebas unitarias móviles y regresión `vendor/deepmerge`. |
| `make check` | Ejecuta `lint`, `typecheck`, `migrate`, `test`, checks Django y `expo install --check`. |
| `make security` | `pip-audit`, `npm audit --audit-level=low` y `gitleaks`. |
| `npm run mobile:export` | Compila el bundle Android/Hermes (`apps/mobile/dist`). |
| `make image` | Construye la imagen OCI multi-stage no privilegiada del backend/workers. |
| `bash scripts/smoke_image.sh retiro-backend:<SHA>` | Smoke test real de la imagen (non-root, read-only FS, probes). |
| `make apk` | Compila APK arm64 con clave de desarrollo (requiere `ANDROID_HOME` SDK 36 / JDK 21). |
| `uv run python scripts/seed_e5_synthetic.py --synthetic-only --verify` | Genera datos sintéticos temporales de un solo uso y verifica AT01–AT08 sobre PostgreSQL local. |

### Regresión real de navegador (Playwright/Chromium)

```bash
bash scripts/install_ci_chromium.sh
node --test tests/staging/native-callback.test.mjs tests/staging/recovery.test.mjs tests/staging/diagnostics.test.mjs
```

### Workers y comandos privados auditados

Los procesos técnicos usan identidades SQL separadas y nunca exponen CRUD administrativo web:

```bash
python apps/backend/manage.py runworker --archive --check
python apps/backend/manage.py runworker --notifications --check
python apps/backend/manage.py verify_archive --help
python apps/backend/manage.py family_ops --help
python apps/backend/manage.py notification_ops --help
python apps/backend/manage.py pickup_correction --help
python apps/backend/manage.py recovery_ops --help
python apps/backend/manage.py retention_ops --help
```

## Superficie HTTP y aplicación móvil

- **Probes y capacidades públicas**: `/` (informativa), `/health/live`, `/health/ready`, `/v1/capabilities`.
- **Identidad y portal web** (`E1_IDENTITY_ENABLED`): `/auth/login`, `/auth/callback`, `/auth/logout`, `/portal/`, `/v1/auth/mobile/*`, `/v1/me`, `/v1/system/school-access-records`.
- **Familia** (`E2_FAMILY_ENABLED`): `/v1/family/capabilities`, `/v1/activation/redeem`, `/v1/students`, `/v1/caregivers`, `/v1/authorizations`, `/v1/me/notification-device`.
- **Puerta y QR** (`E3_PICKUP_ENABLED`, solo sintético): `/v1/pickup/capabilities`, `/v1/authorizations/{id}/issue-qr|reschedule`, `/v1/guard/resolve-qr|caregiver-photo|confirm-pickup|operations/{id}|report-handover`.
- **Consultas y avisos** (`E4_OPERATIONS_ENABLED`): `/v1/operations/capabilities`, `/v1/me/pickups`, `/v1/school/pickup-records`.
- **App móvil (`apps/mobile/`)**: pantallas independientes de Bienvenida, Activación, Familia (Estudiantes → Detalle → Cuidador / Autorización / QR diferido), Historial, Cuenta/Avisos y flujo de Guardia en 4 pantallas (Inicio, Escáner, Verificación presencial, Operación en vivo con cuenta regresiva monotónica).

Para CI/CD, operación en AWS, descarga privada del APK, retención y recuperación, consultar [docs/runbooks/operations.md](docs/runbooks/operations.md).
