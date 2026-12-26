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

Base en `main` (`7d6cc2a`, PR #42): [CI 51862883038](https://github.com/A-PerfectStranger/special-funicular/actions/runs/51862883038) aprobado y [CD 51864091962](https://github.com/A-PerfectStranger/special-funicular/actions/runs/51864091962) aprobó staging completo (E1/browser/cloud/archive-drill, E2/E3, E4 operations y APK privado); `production-prepare` bloqueó al haber expirado la ventana previa de pasarela productiva.

Rama `feat/mobile-multipage-ui-and-e5-data` desde `main` (`7d6cc2a`):
- UI móvil multipantalla (`apps/mobile/`): reescritura completa de la pantalla única a navegación por pilas y pestañas inferiores (`navigation.ts`, `theme.ts`, `familyForm.ts`, `components/ui.tsx`) con soporte de botón Atrás de Android (`BackHandler`), máscara de privacidad preservando el formulario de foto (`SessionVisibility`), refresco real de capacidades en `checkConnection`/`signIn`, pantallas dedicadas de Bienvenida, Activación, Estudiantes, Detalle de estudiante, Cuidador, Autorización (chips de días y atajos en zona IANA), QR diferido, Historial, Cuenta/Avisos y flujo de Puerta Guardia en 4 pantallas (Inicio, Escáner, Verificación presencial, Operación en vivo con cuenta regresiva monotónica y reintento idempotente bloqueado).
- Datos temporales sintéticos E5 de un solo uso y suite completa AT01–AT08 (`scripts/e5_fixture_data.py`, `scripts/seed_e5_synthetic.py`, `tests/test_e5_fixtures.py`, `tests/integration/test_e5_acceptance.py`): dos escuelas (`America/Bogota`, `America/Guayaquil`), dos familias por escuela (principal/secundario y múltiples hijos), estudiante bloqueado, cuenta revocada, 20+2 guardias, administradores y fotos JPEG sintéticas, sin resetear evidencia ni cohortes previas.
- Validación local: `make check` aprobado (576 Python/PostgreSQL con roles reales, 47 pruebas móviles + 2 `vendor/deepmerge`, `ruff`, `cfn-lint`, `eslint`, `mypy` estricto 180 archivos, `tsc`, Django `check`, `makemigrations --check`, `expo install --check`), `npm run mobile:export` (Android/Hermes), `pip-audit` (0) y `npm audit` (0). Ejecución directa de `scripts/seed_e5_synthetic.py --synthetic-only --verify` aprobada sobre PostgreSQL local (p95 carga 20 guardias `<= 2 s`, recuperación/epoch/WORM RTO `< 2 s`).

Pendiente con acceso AWS / Expo / Android físico:
1. Revisar resultados de CI/CD del nuevo PR/SHA (incluido APK privado de staging con la nueva UI multipantalla).
2. Probar el nuevo APK de staging en Redmi 10C/Android 13 (pasos 1–10 de E5, diagnóstico N01–N06 de registro push, aviso real Expo/FCM, cámara, puerta multipantalla y actualización).
3. Con sesión AWS de operador (cuenta `028364485203`/`us-east-1`): ejecutar ensayos reales AWS de AT08 (carga 15 min 20 guardias/5 rps, inyección de fallos y simulacro RDS restore + `recovery_ops` + RTO <=30 min), comisionar `production-e5.yaml`, firma/distribución productiva del APK y activar escuela real solo tras cumplir todos los gates.

Staging `e4_enabled=true`. Ambos destinos `pickup_enabled=false`/`synthetic_only=true`; producción E1–E4 apagados. Resultados por commit en Actions; planes/logs/evidencia privados fuera de Git. El despliegue técnico no acredita uso con estudiantes reales.
