# P1 Runtime Reliability: diagnóstico local de ciclos y gate de producción

## Decisión, 26 de octubre de 2026

CURRENT STATE: main `2740b8e9e3004a8c468b8c13e13c9a881b6b6de4`, monitor v43,
job 9, diez despachos independientes cada cuatro horas. Un BOOT_ERROR anterior
al handler no actualiza health. `healthy` conserva el último resultado conocido;
no acredita el ciclo esperado.

DECISION PROVENANCE: P1-A (`afd5156`) introdujo despacho independiente y admisión;
P1-B (`2740b8e`) corrigió integridad comercial GOG/Steam. No se reabren esas decisiones.
AUTHORITY CHECK: Product Authority 3 Sep, Bilingual Addendum 13 Sep, Technical Audit
20 Aug y autorización explícita de Johan de diagnóstico/REFINE local.

KEEP: monitor, imports, RPC, persistencia, scheduler y semántica de health.
REFINE: herramienta offline de diagnóstico con fixtures y este procedimiento.
REPLACE: nada. Causa raíz BOOT_ERROR: INCONCLUSIVE. Recovery retry: NO JUSTIFICADO.
El defecto corregido es la interpretación operacional de evidencia; no el arranque alojado.
La auditoría precommit encontró dos falsos PASS en la primera versión offline. Este
REFINE conserva el mismo alcance y corrige únicamente consistencia de contadores y
evidencia temporal, con autorización local posterior de Johan. No cambia v43.

## Contratos comprobados

- `20261023160029_campaign_monitor_store_admission.sql`: claim bloquea la fila;
  valida ciclo UTC de cuatro horas, no futuro y antigüedad máxima de 15 minutos.
  Rechaza ciclo ya admitido, incluso después de expirar el lease de diez minutos.
  `monitor_last_cycle` significa admisión, no éxito. `monitor_invocation` es un UUID
  de aplicación, distinto del `execution_id` del runtime.
- Release solo limpia invocation/lease si coincide el UUID. No borra last_cycle.
  El handler conserva el lease ante resultado incierto o fallo de escritura de health.
  Las definiciones remotas de claim/release se contrastaron con esta migración.
- `20261023160058_campaign_monitor_store_dispatch.sql`: diez `net.http_post` en una
  transacción. Logs `dispatch-enqueued` contienen requestId/storeSlug/cycleId.
  El cron exitoso acredita el encolado, no el resultado comercial.
- Job 9 activo: `0 */4 * * *`; MD5 del comando
  `27e52291081b82dd2de89d7b207b8779`. Sin alteraciones.
- pg_net envía después del commit. Las respuestas tienen TTL de seis horas en el
  baseline observado. `net._http_response.created` no es hora de finalización HTTP.
  Ausencia de fila puede significar procesamiento en curso, purga o evidencia incompleta.
  [Contrato oficial pg_net](https://supabase.com/docs/guides/database/extensions/pg_net).
- El body HTTP contiene `cycleId`, `mode`, `requestedStores`, `succeeded`, `failed`,
  `outcomes`. Cada outcome incluye storeSlug, invocationId, cycleId, ok y persistenceStatus.
  Los logs existentes permiten correlacionar store-admitted, persistence-complete,
  store-complete y campaign-monitoring.complete.

## Uso offline y extracción de evidencia

En v48 se mantiene la correlación por ciclo, tienda e invocation. La cobertura del
ciclo se lee del outcome y del terminal correlacionados. Un PASS con cobertura
parcial acredita ejecución y persistencia, pero deja abierta la confirmación del
conjunto completo de campañas. Las capturas históricas sin cobertura explícita
devuelven `null`. La racha y el último error pertenecen a la fila de health en
la captura. Para confirmar recuperación, comparar el último éxito y el reinicio
del contador contra los terminales de los ciclos correspondientes.

Requiere el Node del proyecto (soporte de imports TypeScript ya usado por sus tests).
No lee .env, no abre conexiones, no conoce secretos y no realiza acciones remotas.
No modifica archivos de evidencia. Acepta un máximo de 20 MiB por archivo.

```powershell
node tools/campaign-cycle-report.mjs 2026-10-26T16:00:00Z C:/ruta/snapshot.json C:/ruta/logs.json
```

Código de salida 0: runtimeGate PASS. 2: evidencia no PASS (incluye pendiente o desconocida).
1: argumentos/evidencia inválidos. `productionGate` siempre es NOT_EVALUATED: no
certifica ausencia de END indebidos, identidad comercial o seis ciclos consecutivos.
No automatizar reintentos en función de este código de salida.

1. Obtener los logs del ciclo con una consulta de solo lectura. En el conector
   `query_logs`, fijar inicio y fin explícitos; comenzar diez segundos antes del ciclo
   y terminar después de los resultados. Esta es la proyección ClickHouse:

```sql
select timestamp, source, event_message,
       log_attributes['execution_id'] as execution_id
from logs
where source in ('postgres_logs', 'function_logs', 'function_edge_logs')
  and (event_message like '%campaign-monitoring%'
       or event_message ilike '%boot%' or event_message ilike '%error%')
order by timestamp
limit 1000
```

Exportar el array `result` como `logs.json`, no el envoltorio textual MCP.
Si se alcanza el límite, dividir la ventana y reunir los resultados sin duplicarlos.
Los event_message deben conservar el JSON real, sin añadir escapes de presentación.
La herramienta usa solamente eventos postgres/function; conservar edge logs sirve
para la revisión adicional de 503, 546, CPU y execution_id.

2. Extraer los requestId de `dispatch-enqueued` del ciclo exacto. Nunca inferir IDs
   por orden, sumar al ID anterior o asociar un 503 a una tienda por posición.
   Capturar después un snapshot SQL. Ejemplo REAL del ciclo 16:00; sustituir la lista
   completa por los IDs verificados cuando se investigue otro ciclo:

```sql
with request_ids(id) as (
  values (566::bigint),(567),(568),(569),(570),(571),(572),(573),(574),(575)
)
select jsonb_build_object(
  'capturedAt', statement_timestamp(),
  'health', (select coalesce(jsonb_agg(jsonb_build_object(
    'store_slug',store_slug,'status',status,
    'consecutive_failures',consecutive_failures,'last_error_code',last_error_code,
    'last_succeeded_at',last_succeeded_at,'monitor_last_cycle',monitor_last_cycle,
    'monitor_invocation',monitor_invocation,'monitor_lease_until',monitor_lease_until
  )), '[]'::jsonb) from public.sales_source_health),
  'responses', (select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id::text,'status_code',r.status_code,'timed_out',r.timed_out,
    'content',r.content,'created',r.created
  )), '[]'::jsonb) from net._http_response r join request_ids i using(id)),
  'pendingRequestIds', (select coalesce(jsonb_agg(q.id::text),'[]'::jsonb)
    from net.http_request_queue q join request_ids i using(id))
) as snapshot;
```

Guardar solo el objeto `snapshot` como `snapshot.json`. IDs como strings para evitar
pérdida de precisión bigint. No exportar headers ni Vault. Evitar `SELECT *`.
El snapshot SQL y los logs no son una captura atómica entre servicios: una carrera,
logs retrasados o truncados producen UNKNOWN, no PASS. Recolectar evidencia de nuevo
cuando termine el ciclo, sin invocar el monitor. Guardar exportaciones fuera del repo
antes de que expire pg_net; no convertirlas en nuevas tablas de producción.

## Interpretación conservadora

| Estado | Evidencia exigida / significado |
| --- | --- |
| PASS | Un despacho e ID únicos; HTTP 200 válido; mismo ciclo/store/invocation en outcome y terminal; admisión y persistencia completada correlacionadas; resumen complete exitoso; sin diagnósticos de escritura/release fallidos. |
| BOOT_ERROR | 503 con code BOOT_ERROR, sin ejecución observada ni claim del ciclo en el snapshot. No afirma certeza histórica de ausencia de ejecución cuando falta telemetría. |
| HTTP_FAILURE | Respuesta no 200 o timeout explícito. No acredita que no hubo escrituras. |
| TERMINAL_FAILURE | Outcome y terminal correlacionados con ok=false, sin persistencia explícitamente incierta/conflictiva. |
| PERSISTENCE_INCOMPLETE | Terminal y outcome declaran incomplete-or-unknown o conflict. |
| NOT_STARTED | Ciclo futuro, o request aún en cola sin ejecución/claim del ciclo observados. No es un fallo definitivo ni PASS. |
| UNKNOWN | Respuesta ausente/expirada, HTTP 200 inválido, logs insuficientes, duplicados o contradicciones. Equivale a INSUFFICIENT_EVIDENCE. |

El reporte separa healthStatus de healthFreshness y muestra último éxito, último claim,
lease activo en la captura y conteos de eventos. RECENT_NOT_PROOF no sustituye terminales.
SUPERSEDED significa que health ya refleja un ciclo posterior. Un lease nulo no demuestra
que nunca se admitió una ejecución: release lo borra. Un lease vencido tampoco autoriza retry.
No se deduplican automáticamente logs ambiguos. Las entradas deben proceder de capturas
confiables; el reporte verifica consistencia, no autenticidad criptográfica del export.

Para PASS, `campaignsUpserted` y `campaignsEnded` deben ser los mismos enteros no
negativos en persistence-complete, store-complete y el outcome HTTP: v43 publica
las mismas variables en esas tres fuentes. `campaignsDetected` solo se contrasta
entre terminal y outcome; no se iguala a los upserts ni se exige en persistence-complete.
Una discrepancia produce UNKNOWN con `PERSISTENCE_COUNTER_MISMATCH` y los nombres
de campos afectados. Una contradicción no prueba por sí sola una escritura incompleta.

También se exigen timestamps de despacho, store-start, admisión, persistencia
completada, terminal, resumen complete, response.created y el intervalo startedAt /
finishedAt del body HTTP. Los logs adicionales incluidos de esa ejecución deben
tener timestamps válidos. Todos deben estar dentro del ciclo/capturedAt; el inicio
del handler no puede ser posterior a su final. Ausencia, formato inválido o valores
fuera de esos límites producen UNKNOWN con los campos identificados en reason.

`capturedAt` procede del snapshot PostgreSQL. El timestamp de query_logs procede
del export ClickHouse UTC, que puede omitir el sufijo; solo para ese campo se acepta
UTC implícito. Los demás requieren zona explícita. Se conserva precisión hasta
nanosegundos, incluido el capturedAt original; no se redondean microsegundos para
admitir evidencia futura ni se introducen tolerancias. Estos límites evalúan la
consistencia del paquete exportado, no sincronización perfecta entre servidores.
Si hay desfase de relojes no demostrable o capturas mezcladas, el resultado es
UNKNOWN y exige revisar/recolectar evidencia, no atribuir un fallo al monitor.

No se ordenan los distintos logs entre sí ni se exige que su timestamp sea anterior
a finishedAt: su entrega puede retrasarse. `response.created` pertenece a pg_net /
su transacción; puede preceder el log de despacho y NO equivale a recepción HTTP.
El finishedAt requerido es el del body HTTP del handler, no last_succeeded_at de
health: v43 puede fijar ese último antes de completar las escrituras. Health sigue
siendo información histórica separada y no sustituye ninguna prueba temporal.
Un éxito o claim de health posterior a su captura produce UNKNOWN; uno anterior
al ciclo no invalida terminales históricos correlacionados. Un lease futuro es un
plazo de expiración legítimo, no un evento ocurrido: no se rechaza por ese motivo.

## Evidencia observada y recuperación

26 Oct 16:00: diez dispatch-enqueued correlacionados con requests 566–575, nueve
respuestas HTTP 200, nueve terminales y persistencias completadas. Request 574 es
Battle.net, 503 BOOT_ERROR a las 16:00:11.230 UTC, sin execution_id. Snapshot 18:37 UTC:
cola vacía, Battle.net healthy, último éxito 04:00:08.371, último claim 04:00;
148 campañas / 148 claves únicas. Replay offline: nueve PASS y un BOOT_ERROR/STALE.
No hubo END en los nueve outcomes. Esto no verifica por sí solo toda la integridad histórica.

Un retry previo a admisión podría ser admitido si se prueba el BOOT_ERROR del request
exacto, no hay ejecución competidora y aún se está dentro de 15 minutos. Esa posibilidad
no constituye un mecanismo de recuperación implementado ni garantía de seguridad.
El bloque cron actual no puede consultar el resultado HTTP antes del commit. Hacerlo
después necesita otro punto de ejecución; no se introduce aquí. En 18:37 la ventana de
16:00 ya expiró. No quitar cycleId ni modificar last_cycle para forzar un reintento.

Tras admisión, duplicate-cycle bloquea un nuevo request del mismo ciclo aun al vencer
el lease. Un timeout, 503 genérico, ausencia de terminal o resultado perdido puede ocultar
escrituras; no es autorización para repetir. Mantener las reservas/publicaciones Epic y
PlayStation, el aislamiento y las campañas verificadas. Retry automático: NO JUSTIFICADO.

## Inicialización y límites de evidencia

La comparación previa v42/v43 y los 80 procesos Deno siguen siendo evidencia válida;
no se repitió la investigación completa. Entry/index/config inalterados; cambios de v43
limitados a lógica comercial GOG y Steam. Grafo estático actual: 29 módulos locales,
312654 bytes de fuentes en este checkout (no tamaño ESZIP ni memoria del worker).
Grafos por adaptador: 7–9 módulos, 21643–74351 bytes; comparten dependencias, no sumar.

Medición adicional: tres procesos Deno 2.9.6 Windows por entry/adaptador, watchdog 15 s,
fetch prohibido y Deno.serve interceptado. Entry completo: 13.68–15.60 ms transcurridos,
15–16 ms de CPU de proceso (`node:process.cpuUsage` de Deno). Adaptadores aislados:
3.17–5.14 ms, CPU reportada 0 o 15 ms; la resolución de Windows no permite interpretar
esos ceros como coste nulo. Caché local existente, sin supervisor ni asignación alojada.
No es benchmark de cold start Supabase ni prueba de cumplimiento de su presupuesto.

Imports dinámicos podrían desplazar evaluación hasta después del handler, pero no se
ha demostrado ventaja relevante en el bundle/runtime publicado ni causalidad con los
10–11 segundos del BOOT_ERROR. Alterar el camino de errores y admisión exige pruebas
adicionales. KEEP imports estáticos; no fabricar una optimización como reparación.

## Cierre y publicación

Publicación remota del monitor: NO; este diff solo mejora diagnóstico local.
Revisión/commit del utilitario: autorización separada, sin deploy asociado.
Solicitar telemetría interna a Supabase con deployment v43, timestamps y request IDs;
esa comunicación no fue enviada. No atribuir el fallo a una tienda ni a plataforma sin
evidencia. La deprecación TLS anunciada el 12 Oct empieza como pronto el 10 Nov y no
explica estas respuestas HTTP BOOT_ERROR del 26 Oct.

Seis ciclos automáticos consecutivos de cuatro horas deben tener diez despachos,
diez HTTP exitosos, diez tiendas únicas, diez terminales correlacionados y persistencia
completada; además revisar logs por BOOT_ERROR/546/CPU y evidencia comercial por
duplicados, END indebidos y regresiones GOG/Steam. Cualquier UNKNOWN deja el gate abierto;
cualquier fallo rompe la secuencia. Cron succeeded, health healthy o un único ciclo
correcto nunca sustituyen ese gate. No realizar POST manual para producir evidencia.

## Validación local del REFINE

- 31 pruebas del reporte: las 19 anteriores más 12 regresiones de contadores,
  timestamps ausentes/imposibles, precisión temporal y orden de entrega legítimo.
- Suite Node completa: 610/610. Deno: 125/125 (94 existentes + 31 del reporte).
- PostgreSQL local PGlite: 8/8, incluidas admisión, ventanas, idempotencia y
  reservas/publicaciones Epic/PlayStation. No es una base remota.
- Deno check del entrypoint, TypeScript sin emisión y ESLint: PASS.
- Diff sin errores de whitespace; siete hashes protegidos coincidentes.
- Replay de exportación real 16:00: runtimeGate NOT_PASS, nueve PASS y Battle.net
  BOOT_ERROR/STALE. Salida 2 esperada, no error de ejecución del utilitario.
- Sin build Next: cambio operacional acotado, sin frontend ni configuración Next;
  no se invoca el generador que puede escribir next-env.d.ts.

Los fallos prearranque de los tests son fixtures de evidencia, no reproducción del
BOOT_ERROR alojado. Riesgos residuales: retención de logs/respuestas, exportación
incompleta, carreras entre capturas, duplicados de entrega de logs y limitaciones del
runtime local. Esos casos conservan UNKNOWN; no autorizan retries ni cierres comerciales.
