# Guía operativa — CI/CD, AWS y comandos privados

Referencia operativa consolidada para despliegues, infraestructura AWS, operaciones técnicas auditadas, distribución privada de APK y recuperación. El contrato de API está en [tests/contracts/openapi.yaml](../../tests/contracts/openapi.yaml) y la configuración pública por entorno en `infra/environments/`.

## 1. CI/CD y entornos

- **Entornos**: [staging.json](../../infra/environments/staging.json), [production.json](../../infra/environments/production.json) y [retention.json](../../infra/environments/retention.json). Validar estructura con `python3 scripts/validate_deploy.py infra/environments/<entorno>.json`.
- **Pipeline** (`.github/workflows/ci.yml` y `cd.yml`):
  1. PR hacia `main`: ejecuta `quality` (`make check`, Playwright/Chromium, `mobile:export`, `pip-audit`, `npm audit`, `gitleaks`), construye la imagen OCI inmutable (`backend-image`) y compila el APK de desarrollo (`development-apk`).
  2. Integración en `main`: `cd.yml` autentica mediante OIDC efímero (`scripts/aws_oidc.py`, sin claves AWS estáticas), publica la imagen por digest en ECR, ejecuta migración aislada (`migrate_locked`) y despliega staging con sus gates (`e1-checks.yml`, `e2-checks.yml`, `e4-checks.yml`, APK privado de staging y verificación WORM independiente).
  3. Promoción a producción: serializada por entorno (`cancel-in-progress: false`), reutiliza exactamente el mismo digest OCI, exige preflight financiero y bloquea (`BLOCKED`) si el destino no está comisionado o su ventana venció.
- **Rollback**: únicamente de código compatible (digest anterior). Nunca bajar esquema, restaurar base de datos ni eliminar evidencia como rollback de versión.
- **Cambios solo de documentación**: `scripts/release_scope.py` permite omitir builds/despliegue solo cuando el diff verificado toca exclusivamente `README.md` o `docs/runbooks/*.md`.

## 2. Infraestructura AWS y presupuesto

- **Cuenta / Región**: `028364485203` en `us-east-1`, plan `FREE` y techo total de **USD 150 brutos** (verificado antes de cada mutación).
- **Retención productiva objetivo** (`infra/environments/retention.json`): evidencia/manifiestos 90 días (`COMPLIANCE`), custodia mínima de claves KMS >= 97 días, datos operativos 30 días tras baja, fotos 7 días tras fin de autorización, backup RDS 1 día (para conservar plan FREE).

| Plantilla (`infra/aws/`) | Responsabilidad |
| --- | --- |
| `github-preflight.yaml` | Rol OIDC de solo lectura para verificar facturación/créditos. |
| `budget.yaml` | Presupuesto bruto total y alertas SNS. |
| `staging-base.json` / `staging-lifecycle.yaml` | VPC/RDS privados, ECR inmutable, roles Deploy/Migrate y retirada automática (ventana 3 h). |
| `e1-staging.yaml` | Cognito TOTP, bucket S3 Object Lock WORM (7 días sintético), claves KMS y roles aislados. |
| `e4-operations.yaml` / `e4-staging.yaml` | Bucket privado de APK (`MobilePublisher`), SNS técnico y worker notificador Expo Push. |
| `production-base.json` / `production-lifecycle.yaml` | VPC/RDS productivos aislados, KMS propio, secretos y ventana técnica acotada. |
| `production-e5.yaml` | Cognito TOTP productivo, WORM `COMPLIANCE` 90 días, claves KMS separadas con protección de borrado y verificador OIDC independiente. |

### Comandos frecuentes de operador (CloudShell)

Ejecutar desde un checkout limpio del SHA aprobado de `main` con identidad humana de operador:

```bash
# 1) Sincronizar callback de Cognito si ECS Express cambió de origen tras una retirada
python3 -m scripts.sync_staging_origin --sha "$(git rev-parse HEAD)"

# 2) Reponer pool de cohortes sintéticas E2/E3 (1..8 cohortes de un solo uso; nunca resetear historia)
python3 -m scripts.provision_e2_fixtures --sha "$(git rev-parse HEAD)" --trial-id "$(uuidgen)" --pool-size 4 --synthetic-only

# 3) Descargar APK privado de staging validando origen activo y SHA-256 del manifiesto de Actions
python3 -m scripts.private_mobile download --sha SHA_DESPLEGADO --expected-sha256 CHECKSUM_ACTIONS

# 4) Preflight y comisión productiva (requiere plan de costes privado en work/)
python3 -m scripts.production_preflight --cost-plan work/production-cost-plan.json
python3 -m scripts.commission_production --step foundation --sha SHA --digest sha256:DIGEST --cost-plan work/production-cost-plan.json
python3 -m scripts.commission_production --step commission --sha SHA --digest sha256:DIGEST

# 5) Diagnóstico público TLS / probes de un origen desplegado
python3 scripts/verify_staging.py https://ORIGEN_VERIFICADO --e3-trial --report work/staging-probes.json
```

## 3. Operaciones técnicas privadas auditadas

Estas operaciones usan exclusivamente `IMPORT_DATABASE_URL` (`retiro_importer`, `sslmode=verify-full` en cloud). Nunca inyectar esta credencial en API, web, workers o móvil.

```bash
# Importación bulk (stage -> approve con referencia escolar -> promote), invitaciones y cambios técnicos
python apps/backend/manage.py family_ops stage --id "$BATCH_ID" --sha256 "$HASH" --operator OP --file work/batch.json
python apps/backend/manage.py family_ops approve --id "$BATCH_ID" --sha256 "$HASH" --operator OP --approval REF
python apps/backend/manage.py family_ops promote --id "$BATCH_ID" --sha256 "$HASH" --operator OP
python apps/backend/manage.py family_ops invite --id UUID_PADRE --operator OP --approval REF --output work/invitation.private
python apps/backend/manage.py family_ops technical --id UUID_CMD --operator OP --approval REF --file work/technical.json

# Notificaciones (obtener hashes para allowlist sin exponer tokens, o reintentar aviso agotado)
python apps/backend/manage.py notification_ops device-hashes --file work/op.json
python apps/backend/manage.py notification_ops retry --file work/op.json

# Corrección histórica vinculada (preserva bytes originales y token consumido)
python apps/backend/manage.py pickup_correction --file work/correction.json

# Retención operativa (valida custodia >=97d; bloquea purga si hay referencias activas o incidencias)
python apps/backend/manage.py retention_ops validate --policy infra/environments/retention.json
python apps/backend/manage.py retention_ops apply --policy infra/environments/retention.json --file work/op.json --dry-run

# Recuperación ante desastre (suspende puerta 503, sube epoch, invalida sesiones/QR previos, reconcilia WORM y reabre)
python apps/backend/manage.py recovery_ops status
python apps/backend/manage.py recovery_ops suspend --file work/op.json
python apps/backend/manage.py recovery_ops reconcile --file work/op.json --retention-days 90
python apps/backend/manage.py recovery_ops resume --file work/op.json

# Verificador independiente de cadena/manifiestos WORM (sin escritura SQL/S3/KMS)
python apps/backend/manage.py verify_archive --minimum-sequence HIGH_WATER_EXTERNO
```

### Ensayos sintéticos locales y de carga

```bash
# Genera conjunto sintético E5 de un solo uso y verifica AT01–AT08 sobre PostgreSQL real
uv run python scripts/seed_e5_synthetic.py --synthetic-only --verify

# Harness de carga concurrente (objetivo: 20 guardias, 5 req/s, p95 <= 2.0 s)
uv run python scripts/at08_load_faults.py --guards 20 --rps 5 --duration 900
```

## 4. App Android y diagnóstico de avisos push

- **Identificadores**: Expo `43s1r/retiro-seguro` (`8d55d0cb-2d9f-4a73-bac3-6ad7cab1f04f`), Firebase `retiro-seguro-2ab03`. Paquete staging: `org.retiroseguro.staging` (`retiro-seguro-staging://auth/callback`, firma de desarrollo). Paquete producción: `org.retiroseguro.app` (`retiro-seguro://auth/callback`, requiere firma productiva propia).
- **Códigos seguros de registro push** (nunca exponen tokens ni respuestas crudas del SDK):
  - `N01`: compilación sin configuración push o dispositivo no compatible.
  - `N02`: fallo al crear el canal Android.
  - `N03-DENIED`: permiso de notificaciones denegado en ajustes de Android.
  - `N04`: error obteniendo token nativo FCM/Google Play Services.
  - `N05`: error registrando token con Expo Push.
  - `N06`: rechazo o timeout en `POST /v1/me/notification-device`.
- **Activación escolar real**: desplegar software nunca importa estudiantes ni habilita retiros reales (`pickup_enabled=false` por defecto). Exige completar pruebas físicas en Android, carga/recuperación real en AWS, comisión de `production-e5.yaml`, firma productiva del APK y carga privada aprobada del lote escolar.
