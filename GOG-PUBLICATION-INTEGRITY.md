# GOG — integración local de integridad pública

Informe final: 15 de noviembre de 2026. Implementación local terminada; sin commit, push, deploy, ejecución operativa de Edge Functions ni cambios remotos.

## CURRENT STATE

El diagnóstico del 14 de noviembre reportó 30 campañas GOG almacenadas como Live: 21 destinos soft-404, ocho landings de campaña y una redirección a otra identidad. Son resultados del diagnóstico anterior, no una nueva auditoría remota. La conservación de campañas ante fallos de fuente dejaba esas filas elegibles en la proyección pública.

La integración ahora incluye adaptador, persistencia transaccional, RPC/RLS y filtro del snapshot público. La migración está creada y probada localmente, pero NO aplicada a Supabase remoto. No se han eliminado campañas, alterado identidades ni reconciliado datos de producción.

## DECISION PROVENANCE

La decisión anterior de no convertir páginas faltantes en END era correcta. El defecto era equiparar conservación comercial con elegibilidad pública. El protocolo existente de ausencia no representa verificación del destino y GOG continúa sin contrato de ausencia habilitado.

La autorización posterior permite completar localmente la integración con Supabase. Se reutiliza el protocolo existente de reserva, generación, bloqueo y publicación atómica, con un finalizador exclusivo para GOG. No se sustituye el comportamiento de las otras nueve tiendas.

## AUTHORITY CHECK

Aplicadas Product Authority — Final Consolidation (3 septiembre), Bilingual Public UI Addendum (13 septiembre), Technical Transition Audit (20 agosto), AGENTS.md y las decisiones posteriores autorizadas.

Se preservan evidencia, identidades, fechas y estados comerciales. No se inventan horas, no se fusionan Weekly Deals por nombre, no se usan terceros, TTL ni ausencia parcial para declarar cierre. EN/ES comparten el filtro de datos sin cambios de copy o rutas.

## KEEP / REFINE / REPLACE

- KEEP: claves e identidades de campañas, evidencia comercial, aislamiento de fallos, cobertura parcial y contratos de las otras nueve tiendas.
- REFINE: separación entre presencia en discovery, verificación del destino y elegibilidad de publicación.
- REPLACE: cierre de campañas conocidas basado solamente en el año del slug; ahora requiere evidencia comercial de cierre. Se conserva el filtro conservador de admisión de campañas nuevas con slugs de años anteriores.

## Contrato adoptado

| Observación | Decisión pública |
|---|---|
| Discovery positivo y landing reconocible de la misma identidad, con admisión comercial válida | Publicar o recuperar |
| Soft-404 reconocido del mercado US, incluso si continúa en tabs | Suspender elegibilidad |
| Destino redirige a otra identidad | Suspender elegibilidad |
| Ausencia en discovery parcial | Conservar elegibilidad previa |
| Error HTTP aislado, timeout, markup ambiguo o falta de observación | Conservar elegibilidad previa |
| Soft-404 de otro mercado | Conservar; no demuestra indisponibilidad US |
| Fallo de discovery requerido | No publicar nuevas decisiones |

Suspender nunca significa END ni fabrica una fecha comercial. Una suspensión sobrevive a errores posteriores y se revierte con evidencia positiva nueva. Una campaña nueva sin verificación positiva no se admite. Las ediciones sucesivas de Weekly Deals conservan identidades separadas. No se reemplaza el destino por la home.

## Persistencia, RPC/RLS y lectura pública

La migración `20261115174916_gog_publication_verification.sql` añade tres columnas nullable a `sales_campaigns`: `gog_publication_eligible`, `gog_publication_checked_at` y `gog_publication_evidence`. Las restricciones reservan estos campos para GOG. No introduce tablas, borrados ni backfill.

`finalize_gog_publication_scan` permite ejecución solamente a service_role y usa el finalizador atómico existente. Valida identidades, destinos oficiales, decisiones, duplicados y correspondencia entre campañas admitidas y comprobaciones positivas. Una observación inválida revierte filas y puntero de publicación. Reintentos, generaciones obsoletas y conflictos conservan el aislamiento del protocolo anterior.

Las decisiones de suspensión o conservación no actualizan fechas comerciales ni `last_confirmed_at`. El momento y la evidencia de comprobación se registran por separado. La reserva de GOG no habilita reconciliación por ausencia.

La política RLS y `read_sales_public_snapshot` excluyen GOG con elegibilidad explícitamente false. `lib/sales-source.ts` aplica el mismo filtro antes de construir grupos y conteos. NULL conserva compatibilidad inicial: las filas existentes no desaparecen sin observaciones nuevas. Un valor inválido produce fallo explícito de lectura.

## Archivos de la corrección

- `supabase/functions/campaign-monitoring/adapters/gog.ts`: discovery y verificación integrados; lecturas de landing compartidas dentro del ciclo; preservación ante fuentes fallidas.
- `supabase/functions/campaign-monitoring/_shared/gog-page.ts`: helpers de identidad y evidencia extraídos del adaptador.
- `supabase/functions/campaign-monitoring/_shared/gog-publication.ts`: evaluador y contrato de decisiones.
- `supabase/functions/campaign-monitoring/_shared/types.ts`: observaciones GOG en el resultado del adaptador.
- `supabase/functions/campaign-monitoring/index.ts`: finalización GOG mediante RPC; versión del adaptador GOG 20, otras tiendas sin cambio de versión.
- `supabase/migrations/20261115174916_gog_publication_verification.sql`: columnas, restricciones, finalizador y filtros SQL.
- `lib/sales-source.ts`: filtro público defensivo.
- `tests/gog-publication.test.mjs`, `tests/gog-public-snapshot.test.mjs`, `tests/gog-publication-postgres.mjs`: contrato, lectura y pipeline real adaptador → persistencia → PostgreSQL local.
- `tests/gog-integrity.test.mjs`, `tests/backend-adapters.test.mjs`, `tests/sales-integrity.test.mjs`, `tests/campaign-monitor-stabilization.test.mjs`: fixtures positivos, preservación de año anterior, reloj determinista y nueva ruta atómica.
- Este informe.

## Fechas y reloj

La prueba temporal usa un Date simulado y acotado a su fixture; no depende del día real. Se preservan las fechas ya almacenadas, incluidas date-only y exactas, con pruebas SQL de conservación.

La extracción adicional de fechas oficiales date-only queda PENDIENTE: conectarla ahora al expiry compartido introduciría nuevos cierres derivados de calendario. No se ha ampliado esa extracción ni modificado el lifecycle compartido. Una fecha sin hora no se convierte en medianoche. Esto no bloquea la integración de elegibilidad completada.

## Verificación local

- `npm test`: 637/637, cero fallos o saltos.
- `npm run lint`: correcto.
- TypeScript del proyecto, sin emisión ni incremental: correcto.
- TypeScript estricto del módulo de publicación GOG: correcto.
- Deno check del entrypoint de monitoring: correcto.
- Suite Deno de integridad comercial: 95/95.
- Suite Deno de publicación GOG: 23/23.
- PostgreSQL local con PGlite: 17/17 (nueve pruebas de integración GOG y ocho existentes de estabilización). Se aplican las migraciones reales en memoria y se prueban rollback, permisos, RLS, snapshot, recuperación, reintentos, conflictos y conservación de las otras nueve tiendas.
- `npm run build -- --webpack`: correcto, 35/35 páginas, en directorio aislado sin .env ni copia de next-env.d.ts.
- HTTP smoke del build: 14 rutas EN + 14 ES, cuatro redirects, 17 respuestas 404 reales, canonicals, SEO español, negociación de idioma, sitemap y robots correctos.
- `git diff --check`: correcto, únicamente avisos de normalización LF/CRLF.

La validación SQL usa PostgreSQL/WASM y secuencias de generaciones en conflicto; no equivale a una prueba de concurrencia multiconexión en Supabase alojado. Todas las fuentes oficiales de las pruebas son fixtures: ninguna prueba ejecuta el monitor remoto.

PGlite 0.5.16 se instaló exclusivamente en `C:/Users/johan/AppData/Local/Temp/lobodeals-gog-integration-qa`; no se modificaron dependencias ni lockfile del proyecto. Build aislado: `D:/Proyectos/lobodeals-gog-integration-build-dgLEIb`. No contiene .env y utiliza una junction a node_modules existente.

## Trabajo local preservado

Verificados sin cambios mediante SHA-256 los diez archivos preexistentes: `components/about-page.tsx`, `lib/messages/en.ts`, `lib/messages/es.ts`, `lib/monetization.ts`, `next-env.d.ts`, `tests/bilingual-interactions.test.mjs`, `tests/phase-8.test.mjs`, `P1-RUNTIME-RELIABILITY.md`, `tests/campaign-cycle-report.test.mjs` y `tools/campaign-cycle-report.mjs`.

No se restauró, normalizó ni stageó next-env.d.ts. No se leyeron ni expusieron secretos.

## Riesgos y pasos necesarios para producción

1. Obtener autorización separada para publicación y aplicación remota. Esta entrega no cambia producción.
2. Aplicar primero la migración aditiva; después publicar Edge Function y frontend compatibles. El runtime nuevo depende del RPC nuevo.
3. Revisar las observaciones de los ciclos programados normales y la actualización del snapshot/caché público. Mantener el scheduler de las diez tiendas; no hacer reconciliación manual ni backfill por antigüedad.
4. No prometer que desaparezcan automáticamente las 21 URLs del diagnóstico: NULL conserva visibilidad inicial, los fallos preservan y los soft-404 de mercados distintos de US no justifican suspensión US.
5. Supervisar recuperación y motivos de suspensión. El formato oficial puede cambiar; markup ambiguo conserva en vez de inventar conclusiones.
6. Cualquier rollback debe preservar columnas e historial y revisarse por separado. No se prepararon drops, resets ni eliminación de observaciones.

Los directorios de validación anteriores `C:/Users/johan/AppData/Local/Temp/lobodeals-gog-build-aGm350` y `D:/Proyectos/lobodeals-gog-build-WlHcjN` permanecen: su limpieza fue rechazada previamente por revisión automática con motivo «blocked by policy». No se intentó otra vía de borrado. No contienen .env; sus junctions no deben recorrerse al limpiar.

## Publicación autorizada — 15 de noviembre de 2026

Esta sección actualiza el estado local descrito arriba. El usuario autorizó explícitamente migración, Edge Function, commit, push y publicación de esta corrección exclusivamente.

- Preflight: Git local/remoto y Vercel correspondían a `2740b8e9e3004a8c468b8c13e13c9a881b6b6de4`; Edge v43 coincidía con sus 29 archivos. Los nueve adaptadores restantes no cambiaron.
- Base actual: 67 campañas GOG (34 Live, 33 ended); diez fuentes healthy, último ciclo 15 noviembre a las 16:00 UTC. Estos números sustituyen al diagnóstico histórico para validar esta publicación.
- Migración aplicada mediante Supabase: `20261115174916_gog_publication_verification`. Supabase asignó la versión al aplicarla; el archivo local y su referencia de prueba se sincronizaron sin cambiar el SQL revisado.
- Verificación posterior: mismas huellas de todos los campos preexistentes por tienda, cero identidades duplicadas, cero observaciones fabricadas, RLS activo. RPC de escritura exclusivo de service_role; snapshot público conserva sus permisos anteriores.
- Edge Function `campaign-monitoring` v44 ACTIVE; 31 archivos verificados contra la entrega. Se conserva verify_jwt=false y la autenticación propia existente. No hubo invocación operativa manual.
- Comprobaciones adicionales: 12/12 SQL + loader público; tras sincronizar la versión de migración, 9/9 SQL. Se reutilizan las suites generales, Deno, lint, TypeScript y build anteriores al no cambiar la implementación.
- Pendiente al preparar este commit: push/deployment Vercel y observaciones del siguiente ciclo programado. Las pruebas locales demuestran suspensión y recuperación; todavía no se declaran demostradas con observaciones nuevas en producción.

El resultado operativo final, SHA y deployment se entregan en el informe de cierre de la conversación. No se realizará backfill ni reconciliación artificial para conseguir un PASS.
