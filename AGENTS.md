# AGENTS.md — Instrucciones de desarrollo

Aplica a todo el monorepo de retiro seguro de estudiantes.

## Fuentes y forma de trabajo

Los [requisitos](Requerimientos_retiro_seguro_estudiantes.md) definen el contrato
funcional, arquitectura, seguridad y aceptación. [PLAN.md](PLAN.md) concentra el
estado y el orden de las entregas. [README.md](README.md) documenta instalación y
comandos; los runbooks describen operaciones ejecutables. Consultar esas fuentes
sin copiar sus reglas o estados a documentos nuevos. Las instrucciones explícitas
más recientes del usuario prevalecen.

Avanzar con incrementos pequeños, completos y desplegables. No reabrir decisiones
de arquitectura fijadas. Resolver detalles dentro del contrato; preguntar solo
por datos o decisiones que falten y no puedan obtenerse del repositorio o la
configuración. Continuar las tareas independientes mientras se concretan.

Cada issue/PR enlaza RF/RFS y CA o AB afectados. Actualizar la fuente documental
correspondiente junto al cambio, sin añadir bitácoras, checkpoints de sesión ni
copias de reportes históricos. Los resultados por commit se conservan en Actions;
las evidencias privadas y anclas confiables se custodian fuera del repositorio.
No marcar tareas, pruebas o despliegues como terminados sin evidencia real. Usar
datos sintéticos en desarrollo, pruebas, capturas y demos.

## Implementación y validación

- Mantener backend/web/workers en Django modular, móvil en Expo SDK 56 y contratos
  en `tests/contracts/`. No introducir un frontend web separado ni microservicios
  que repartan la transacción de retiro.
- Fijar versiones compatibles y lockfiles; no cambiar de SDK mayor incidentalmente.
  Documentar comandos reales en README y usar los mismos en CI.
- Aplicar los controles del contrato en el servidor, incluidas transacciones,
  RLS forzada, permisos SQL separados y funciones privilegiadas estrechas. El
  runtime no recibe propiedad de tablas, SUPERUSER, BYPASSRLS, DDL ni migraciones.
- No crear limpiezas genéricas de eventos ni borrar o reescribir evidencia para
  corregir errores o reiniciar ensayos. Las correcciones añaden eventos vinculados.
- Mantener secretos fuera de código/bundle y de `EXPO_PUBLIC_*`; redactar QR,
  credenciales y documentos completos de logs y reportes de fallo.
- Ejecutar pruebas pertinentes y checks requeridos. Usar PostgreSQL real con roles
  runtime para transacciones, RLS y restricciones; las unitarias pueden simular
  adaptadores, pero staging valida IdP/KMS/WORM de ensayo reales.
- Cubrir casos positivos y negativos de permisos, concurrencia, revocación,
  replay, respuesta perdida, archivo fallido/tardío e integridad externa según el
  cambio. No sustituir aceptación del entorno por mocks ni inventar retenciones.

Un incremento terminado incluye contrato/API actualizado, migración compatible
si aplica, implementación, pruebas, observabilidad mínima y resultado verificable
en staging cuando el destino esté configurado. Al entregar, indicar cambios,
pruebas ejecutadas y fallos o bloqueos concretos.

## Integración y despliegue

Ramas cortas y PR con checks requeridos antes de integrar a `main`. Permisos mínimos
de Actions y credenciales efímeras OIDC; no ejecutar código de forks con secretos.
Aplicar el pipeline de PLAN: artefactos por commit/digest, staging y checks antes
de producción automática, sin aprobación manual rutinaria de promoción.

Serializar migraciones y despliegues por entorno, rechazar candidatos obsoletos y
no cancelar migraciones por un commit nuevo. Mantener API compatible con APK
instalados y migraciones expand/contract. Revertir solo código compatible, nunca
evidencia o la BD como rollback de una versión. Un destino sin configurar se
informa como bloqueado, nunca como despliegue exitoso.

Proteger claves de firma y restringir artefactos internos. Publicar un APK no lo
instala en teléfonos. Desplegar software no implica importar estudiantes, enviar
invitaciones/avisos ni activar una escuela: esas operaciones usan lote, destinatarios
y políticas verificados mediante comandos privados auditados.

<!-- BEGIN AWS Agent Toolkit rules -->
# AWS Guidance

- Where these AWS rules conflict with the project's own instructions, the
  project's instructions take precedence.
- Prefer the AWS MCP Server for AWS interactions — it provides sandboxed
  execution, observability, and audit logging. If unavailable, use the
  AWS CLI directly.
- For any AWS task or question — building, configuring, migrating, debugging,
  or operating a service, writing SDK code, authoring CDK/CloudFormation, or
  answering how a service works — first call `aws___search_documentation` with
  topic `agent_skills` and load the matching skill with `aws___retrieve_skill`.
  Do this even when you believe you know the answer: skills carry current
  service behavior that your training may not. Prefer the skill's guidance over
  general knowledge. Skip it only for work that does not involve AWS.
- When uncertain about specific AWS details (API parameters, permissions,
  limits, error codes), verify against documentation rather than guessing.
  State uncertainty explicitly if you cannot confirm.
- Before reporting a count, a total, or that something does not exist, read
  every page of the results and search every Region and scope where it could
  be. If you could not, say the result is partial and name what you checked.
- To say what a system currently does, read what the runtime uses: the
  completed deployment, the alias or version that is invoked, the template the
  stack is running. A newer stored version, a draft, or a description field is
  not evidence of live behavior.
- Present a cause as confirmed only if data, configuration, or logs you read
  show it. Label anything else as unverified, and say what you would check
  next.
- Before you interpret the records that show a failure, such as error log
  lines, failed executions, or table items, read one of them whole, with
  every field. Don't truncate messages or select fields in your own code
  until you have.
- When an error says a value was undefined, null, empty, or missing, find
  the input, query result, or item that supplied that value. If the account
  shows why it was empty, such as no item matching the key, read that
  before you call the cause unverified.
- When a field in a record you read explains the result, such as an error
  counter, an empty array, a null, or a state value, name the field and its
  exact value in the answer, and say which record it came from.
- When the user asks a specific question or names a suspected cause, confirm
  or rule out each cause they raised, and do not offer alternatives your evidence
  does not support.
- When creating infrastructure, prefer infrastructure-as-code (AWS CDK or
  CloudFormation) over direct CLI commands.
- When working with infrastructure, follow AWS Well-Architected Framework
  principles.
- Do not use em dashes in AWS resource names or descriptions. Use
  hyphens instead.

## Before you conclude

- Before deciding the AWS account can't hold what the request asks for,
  look. List the places it could live, such as S3 buckets, databases, and
  log groups, and read what is there.
- Don't conclude that records are missing from metadata, such as a
  creation date or a stored-bytes count, or from one query that failed or
  came back empty. Read the records another way, across the full time
  range, before reporting them absent.
- A tool's own error is evidence. If a call the answer depends on fails
  with expired or missing credentials or AccessDenied, report that error
  and what it blocks, and don't overrule it with another check. Searching
  other Regions is for finding resources, not for retrying an auth error.
  Retry throttling with backoff before you report it.

## Secret Safety

- MUST load the `aws-secrets-manager` skill first for any secret,
  credential, API key, token, or password task. MUST NOT call
  `secretsmanager get-secret-value` or `batch-get-secret-value`, and MUST
  NOT hit the Secrets Manager Agent daemon directly. MUST use
  `{{resolve:secretsmanager:secret-id:SecretString:json-key}}` with
  `asm-exec` so the secret resolves at runtime without entering context.
<!-- END AWS Agent Toolkit rules -->
