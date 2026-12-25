# Continuidad

[PLAN](PLAN.md) concentra criterios y aceptación; los runbooks contienen comandos.
**Producción técnica comisionada; E4/E5 y uso escolar real siguen pendientes.**
Conservar FREE y techo bruto USD 150, sin reset de cohortes ni evidencias.

## Base acreditada

Main ad4d9645e8e382059599406c34d67735e7af9964, PR #38 integrada.
[CI 43181439878](https://github.com/A-PerfectStranger/special-funicular/actions/runs/43181439878)
aprobado. [CD 43182969257](https://github.com/A-PerfectStranger/special-funicular/actions/runs/43182969257)
aprobó staging, E1, E2/E3, APK privado y WORM: 2.109 eventos/148 s. Solo producción
bloqueó por configuración faltante. La comisión posterior es de operador y no
convierte ese CD en un resultado productivo aprobado.
Digest: sha256:412e2debae5a29f3991c83aa05d6ca6d9c8de35e4ab1f8c93dfbde0cc78b11a9.

## Producción técnica observada

Cuenta 028364485203/us-east-1. Foundation y lifecycle aprobados tras recuperación
restringida: BD originalmente ausente, reuso de una clave y tres secretos,
preflight FREE/gasto/crédito/custodia aprobado y plan privado almacenado en SSM.
**No repetir recover-foundation ni asumir ausencia de BD.**

Comisión de ad4d964 confirmada por el operador: bootstrap y migración aislados
exitCode 0; mismo digest, ingreso solo desde ALB, VPC dedicada y probes TLS
aprobados. El workspace comprobó readiness 200. Configuración pública observada
incorporada a infra/environments/production.json, con negocio deshabilitado.
Origen: https://re-c110c7b9a2de4036966d49e60c4fd66c.ecs.us-east-1.on.aws.
Ventana reportada hasta 2026-11-12 19:57:34 UTC (14:57:34 America/Bogota).
La programación no acredita retirada efectiva ni disponibilidad posterior.

Reportes y planes en el CloudShell del operador, checkout aprobado
$HOME/retiro-operador-55263bd sobre ad4d964: work/production-foundation.json,
production-commission.json, production-migration.json y production-configuration.json.
Solo la última propuesta pública se incorpora al repositorio. Sin identidad AWS
de operador vinculada al workspace, las operaciones privadas se ejecutan allí.
Plan financiero privado: work/production-cost-plan.json o
$HOME/retiro-operador-3bb3056/work/production-cost-plan.json. Cada mutación revalida
vigencia, FREE y coste bruto/reservas. Backup aprobado un día; evidencia 90 días,
custodia mínima 97 días; no reducir reservas ni inventar revisiones de precios.

## APK y aceptación conjunta

APK privado de ad4d964 SHA-256:
6d9521830b858c976f306eaa3921445987da882b1dc3beb3d494144f87436e7a.
Descarga bloqueada LIVE_GATEWAY_REQUIRED: staging fuera de su ventana de tres
horas, sin pasarela activa. La siguiente ejecución debe verificar/recrear origen,
sincronizar únicamente el callback existente si cambia y construir APK del origen
observado. No omitir controles ni usar el binario como vigente con origen retirado.

Ensayo físico confirmado por el responsable sobre el APK anterior de 55263bd:
Redmi 10C/Android 13, instalación al renombrar .apk_ a .apk, conexión, MFA/retorno
nativo, PADRE e1-a-p1, A1/A2 principal, America/Bogota, bloqueo/retorno, datos
ocultos sin red y recuperación online. Permiso denegado correcto; con permiso
concedido falla registro de avisos. Falta el nuevo APK y código N01–N06 para
resolver la causa; registro y recepción no acreditados. Credenciales/TOTP solo
en consola/vault privados. Cámara, puerta, actualización y demás E5 pendientes.

## Continuación

Rama `feat/complete-e4-e5-delivery` desde main `dc186e8`:
- Seguridad de dependencias: `django` 5.2.20, `filelock` 4.7.0, `pillow` compilado desde el commit oficial parcheado `f1d7ae17507a9131ee5f7599dd045a6ef4d40e08` (`python-pillow/Pillow#10641`, `CVE-2026-137940`, regresión C en `test_family_validation.py`, `Dockerfile` multi-stage sin compiladores en runtime, a revertir a PyPI con `pillow>=13.1.0`), restricción `formats=("PNG","JPEG")` y overrides npm -> `pip-audit` (0), `npm audit` (0) y `gitleaks` (0).
- Recuperación integral RFS24/CA-S24/AB17: migraciones `identity.0005`, `pickup.0010` y `pickup.0011`, `ExternalVerifier.export_verified_events`, `pickup/recovery.py` y CLI `recovery_ops` (suspensión `DOOR_SUSPENDED`/503, incremento de `epoch`, invalidación de sesiones/tokens antiguos y reconciliación WORM con bloqueo ante lag/huecos/referencias faltantes).
- Retención operativa RFS17/CA-S17/AB25: `evidence/retention.py`, migración `pickup.0012` y CLI `retention_ops` (validación de custodia >=97 días, purga operativa con bloqueo por referencias/incidencias y verificación de inmutabilidad de evidencia).
- Gate integrado E4 (`tests/staging/e4-browser.mjs`, `scripts/run_e4_browser.py`, `.github/workflows/e4-checks.yml` conectado en `cd.yml`), harness de carga/fallos AT08 (`scripts/at08_load_faults.py`), plantilla `infra/aws/production-e5.yaml` (Cognito MFA, WORM 90d COMPLIANCE, KMS protegido, verificador OIDC independiente) y diagnósticos saneados en `deploy_production.py`.
- Validación local: `make check` aprobado (572 Python/PostgreSQL con roles reales, 42 JS, lint/tipos/migraciones/Django/Expo/`cfn-lint`), 10 pruebas reales Chromium, `mobile:export`, Docker multi-stage no privilegiado + `smoke_image.sh`, `pip-audit` (0), `npm audit` (0) y `gitleaks` (0).

Pendiente con acceso AWS / Expo / Android físico:
1. Con sesión AWS de operador (cuenta `028364485203`/`us-east-1`): actualizar revisión de costes/plan FREE vigente, verificar estado real de staging/producción (retirada de ventana previa de 2026-11-12), comisionar `retiro-staging-e4` (`AllowedDeviceHashes` + `ExpoAccessToken` + SNS), abrir PR/CI/CD, activar `e4_enabled` y ejecutar CD/E4/WORM.
2. Probar APK de staging en Redmi 10C/Android 13 (pasos 1–10 de E5, diagnóstico N01–N06 de registro push, aviso real Expo/FCM, cámara, puerta y actualización).
3. Ejecutar ensayos reales AWS de AT08 (carga 15 min 20 guardias/5 rps, inyección de fallos y simulacro RDS restore + `recovery_ops` + RTO <=30 min), comisionar `production-e5.yaml`, firma/distribución productiva del APK y activar escuela real solo tras cumplir todos los gates.

Staging `e4_enabled=false`. Ambos destinos `pickup_enabled=false`/`synthetic_only=true`; producción E1–E4 apagados. Resultados por commit en Actions; planes/logs/evidencia privados fuera de Git. El despliegue técnico no acredita uso con estudiantes reales.
