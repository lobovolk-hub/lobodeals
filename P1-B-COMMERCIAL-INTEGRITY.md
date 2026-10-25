# P1-B — cierre local comercial, 25 octubre 2026

Veredicto: LOCAL PASS. No publicación, escrituras remotas, POST al monitor,
migraciones ni cambios de scheduler. P1-A Production PASS (seis ciclos) se toma
del estado confirmado por Johan; este paquete no lo vuelve a certificar.

## Estado y autoridad

HEAD, rama main y origin/main: afd5156b587413285489560cca835f28424d2fc1;
remoto comprobado con ls-remote. Staging vacío. Los siete archivos de Johan
conservan los hashes de P1-STABILIZATION.md, incluido next-env.d.ts.
tests/gog-integrity.test.mjs conserva su hash y sus 23 pruebas originales.
gog.ts conserva el parche P1-B.1 y recibe únicamente la corrección adicional
del soft-404 descrita abajo; no se reemplazó ni reconstruyó el parche.

Product Authority (3 septiembre), Addendum bilingüe (13 septiembre), Technical
Audit (20 agosto), AGENTS.md y las instrucciones posteriores gobiernan el cambio.
Sales representa campañas comerciales oficiales. Las demos solas no califican.
La ausencia incierta y la exclusión comercial no inventan fechas ni END.

## CURRENT STATE → DECISION PROVENANCE → AUTHORITY CHECK → KEEP / REFINE / REPLACE

| Área | Estado y procedencia | Decisión local |
|---|---|---|
| GOG P1-B.1 | Dos redirecciones /zh/ incompatibles bloqueaban campañas verificadas. El parche local aísla candidatos y conserva diagnóstico parcial. | KEEP: 23 regresiones originales, incluidas 12 campañas válidas y dos rechazos, pasan. |
| GOG soft-404 | La prueba previa sales-lifecycle convertía ausencia + shell SSR US en END. No contiene un anuncio oficial de fin. | REPLACE: conservar fila y emitir GOG_CAMPAIGN_END_UNVERIFIED. La prueba cambia su expectativa; el END textual positivo sigue probado. |
| Steam Next Fest | La palabra fest satisface el filtro positivo; el filtro compartido reconoce demo singular, no demos plural. | REFINE solo Steam: excluir Next Fest por su clasificación oficial, exigir evidencia comercial para fests genéricos no respaldados por el calendario de Sales. |
| Steam demos complementarias | Una campaña comercial puede también ofrecer demos. | KEEP campañas comerciales; demo/demos no basta para admitir un evento ni veta por sí solo una campaña comercial demostrada. |
| Steam Upcoming | Calendario oficial: 16 campañas, nombres y rangos de fechas; enlaces de registro y navegación, sin landings de consumidor para esas ediciones. | KEEP fuente y destino comprobables; no generar slugs/URLs futuras ni sustituir por la home. |
| Arquitectura v42 | Diez adaptadores, admisión y aislamiento por solicitud, publicación Epic/PlayStation. | KEEP: index.ts, shared, RPC, migraciones, rollback y scheduler sin diff. |

## Evidencia oficial y límites

- https://partner.steamgames.com/doc/marketing/upcoming_events/nextfest/2026october?l=english
  define Next Fest como evento de demos y juegos por estrenar. Su intervalo
  publicado es 19–26 octubre, 10:00 PDT. No es una campaña comercial de Sales.
- https://store.steampowered.com/sale/nextfest?cc=us&l=english
  HTTP 200, 3.100.858 bytes. og:title: Next Fest October 2026 - LIVE NOW;
  og:description describe demos gratuitas. Captura pública con headers del monitor.
- https://partner.steamgames.com/doc/marketing/upcoming_events?l=english
  HTTP 200, 126.138 bytes. Distingue Seasonal Sales, Themed Sale Events (Fests)
  y Next Fest. Las campañas temáticas admiten demos pero priorizan descuentos.
  Los enlaces consumidor encontrados son home y blogs generales, no destinos
  específicos de las 16 ediciones. La búsqueda adicional no verificó un destino
  consumidor adecuado; esto no afirma inexistencia universal de tales páginas.
- https://www.gog.com/promo/20261013_fallout_day
  HTTP 200, 566.431 bytes; redirige a /en/promo/20261013_fallout_day.
  La captura actual presenta shell genérico, país BR, sin texto explícito de END.
  Reproducción offline de esa captura y variante controlada US: cero END,
  cero campañas nuevas y diagnóstico de fin no verificado.
- GOG now_on_sale US: HTTP 200, 409.982 bytes, 13 tabs actuales; Fallout ya no
  aparece. La ausencia de tab no demuestra por sí misma el fin de la campaña.

Las cuatro respuestas se capturaron sin credenciales, con máximo 4 MB por
respuesta y timeout 20 s, fuera del repositorio en
C:/Users/johan/AppData/Local/Temp/lobodeals-p1b-commercial-evidence/.
No se recorrieron productos. La reproducción previa de 17 respuestas/16,4 MB
no se repitió: se conservan su investigación y sus regresiones.

## Históricos: lectura remota, sin escritura

Fallout: campaign_key gog-9902f880a74fe87e86d1ad81, source_uid y official_url
https://www.gog.com/promo/20261013_fallout_day. Sigue ended, nombre contaminado,
starts_at/ends_at/starts_on/ends_on nulos; updated_at 2026-10-24 16:00:07.717 UTC.
La ruta US soft-404 de v42 explica un mecanismo posible, reproducido localmente;
no se conserva aquí la respuesta exacta recibida el día 24, por lo que no se
afirma causalidad histórica concluyente. No se reactiva, renombra ni inventa END.

El nombre over 150 of them are on sale on GOG sigue live en la identidad
gog-2c704f2d25da39a1af6f2bac. P1-B.1 impide readmitir esa frase como nombre
verificado. Eso no borra ni renombra automáticamente una fila no redescubierta.
Una futura corrección nominal requiere evidencia oficial para esa identidad.

Next Fest: steam-a915d665ddc03f92423a3eca, source_uid
https://store.steampowered.com/sale/nextfest. Sigue live en producción con
inicio 2026-10-19 17:00 UTC y fin 2026-10-26 17:00 UTC. El parche no lo devuelve
como campaña comercial ni fabrica END por exclusión. La fila persistida puede
seguir visible hasta su expiración oficial según la reconciliación existente.
Retirarla inmediatamente por clasificación exige una decisión de tratamiento
histórico separada; no se modificó persistencia compartida para lograrlo.

El monitor carga identidades activas, no todas las filas ended. El parche no
introduce una reactivación especial: un redescubrimiento futuro debe aportar
evidencia positiva, y conserva la clave determinista de la misma source_uid.

## Diagnósticos e identidades

GOG conserva GOG_CAMPAIGN_UNVERIFIED/GOG_ARTICLE_UNVERIFIED y coverage=partial.
El nuevo GOG_CAMPAIGN_END_UNVERIFIED distingue una página ausente de un fin.
Steam emite STEAM_EVENT_OUTSIDE_SALES_SCOPE sin reinterpretarlo como cierre.
El contrato v42 ya propaga diagnósticos en outcomes y código/cantidad/cobertura
en logs terminales. No se agregan tablas ni campos de health.

La regresión GOG mantiene source_uid/campaign_key y fechas de Fallout cuando
un tab nominal oficial vuelve a confirmar esa misma identidad. No extrae un
nombre de su URL ni limpia frases para inventarlo. Las pruebas preservan las
URLs de identidad y la procedencia nominal seleccionada.

## Validación

| Gate | Resultado |
|---|---|
| npm test | 579/579 PASS |
| GOG P1-B.1 original | 23/23 PASS, archivo intacto |
| Regresiones comerciales nuevas | 13/13 PASS, incluidas en suite |
| Deno: commercial-integrity-deno.test.mjs | 94/94 PASS, sin permisos de red/escritura |
| PostgreSQL/PGlite: estabilización | 8/8 PASS, base embebida y mocks de cron/net/Vault |
| npm run lint | PASS |
| npx tsc --noEmit --incremental false | PASS |
| deno check --no-lock del entrypoint Edge | PASS, imports resueltos |
| git diff --check | PASS; advertencias LF/CRLF preexistentes |
| Protección | 7/7 archivos Johan + tests/gog-integrity intactos |

Comandos Deno:
`npx --yes deno test --no-lock --allow-read --allow-env tests/helpers/commercial-integrity-deno.test.mjs`
y `npx --yes deno check --no-lock supabase/functions/campaign-monitoring/index.ts`.
No se ejecuta next build en el worktree: next-env.d.ts permanece protegido;
este paquete modifica adaptadores y pruebas, no el frontend.

CPU, Node 24.13.0 / Windows, user+system de process.cpuUsage, sin red:
- Replay del calendario + Next Fest oficiales, cinco iteraciones tras warmup:
  HEAD 1.422 ms CPU / 1.053 ms pared; local 734 ms CPU / 570 ms pared.
  Resultado HEAD 17 campañas (incluye Next Fest), local 16 Upcoming con las
  mismas identidades/nombres/fechas/destinos. No se aumenta el número de fetch.
- Perfil existente con watchdog por subproceso: GOG 1.000 extracciones a
  1/2/4/8 KB: 31/47/78/94 ms CPU; Xbox: 15/16/16/16 ms.
- Diez adaptadores con mocks, 200 ciclos: 1.407 ms CPU total. La suite incluye
  regresión de equivalencia del parser JSON Steam y sus payloads grandes.

Estas cifras no son un SLA, ni prueban el límite del runtime alojado. La carga
conjunta es solo diagnóstico local; producción conserva solicitudes independientes.

## Riesgos y publicación independiente

No se ha cambiado la heurística histórica anterior que trata identidades GOG
de años previos; no interviene en Fallout 2026 y conserva sus regresiones previas.
No se ha auditado aquí cada posible ambigüedad del texto END de todos los adapters.
Los fallos reales de fuentes y futuros cambios de HTML siguen siendo posibles.
Un evento genérico sin evidencia comercial se omite con diagnóstico; el matching
de título/calendario existente conserva sus límites, sin inventar una edición.

Publicación posterior, solo con autorización separada:
1. Revisar este diff comercial y los históricos por separado. Excluir siempre
   los siete archivos de Johan y next-env.d.ts del paquete.
2. Incluir gog.ts, steam.ts, tests/gog-integrity.test.mjs, tests/sales-lifecycle.test.mjs,
   tests/commercial-integrity.test.mjs, tests/helpers/commercial-integrity-deno.test.mjs
   y este informe; volver a comprobar el baseline remoto y hashes protegidos.
3. Commit/push controlados y deployment de la misma Edge desde checkout limpio.
   Sin migraciones, RPC nuevos ni cambios a job 9. Preservar verify_jwt=false.
4. Verificar ciclo automático: diez resultados terminales, diagnósticos, ausencia
   de CPU shutdown, persistencia Epic/PlayStation y cero cierres indebidos.
   No acelerar con POST manual. Separar estabilidad de integridad comercial.
5. Cualquier corrección de históricos necesita evidencia y autorización específica;
   este paquete local no constituye aprobación de escritura de esos registros.

Sin commit/push/deploy, sin SQL de escritura, sin cambios a secretos o producción.
