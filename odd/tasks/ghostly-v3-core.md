# Ghostly v3: núcleo determinístico

**Objetivo:** rehacer el núcleo que ejecuta un objetivo para que casi todo lo haga el código y la IA solo entienda el pedido y dé la revisión final.
**Rama:** `feat/agent-evals` (parte de `feat/judge-state-comparison`). El núcleo nuevo vive al lado del actual, en `packages/runner/src/core/`, hasta ganar la comparación (S11).
**Entrega:** `ask-on-risk`, commits de unas 400 líneas. **Pruebas:** vitest en `packages/runner` y `apps/api`; examen con `evals/agent`.

**Para retomar:** leer hasta `## Log`, buscar la primera tarea sin marcar en `## Tasks` y leer la última entrada del Log.

## Specs

### S1. Quién hace qué
Pedido del usuario: "tratar de hacer que lo mínimo lo haga la IA, en el sentido de que la mayoría de las cosas puedan ser código solo, y la IA es el final el que se encarga de comprobarlo o darlo como correcto."

| Momento | Quién | Qué hace |
|---|---|---|
| 1. Leer la pantalla | Código | Lista numerada de controles, tablas y diálogos |
| 2. Entender el objetivo | **IA** | Plan completo para lo que se ve, más las comprobaciones finales (S3) |
| 3. Ejecutar | Código | Encuentra, completa, hace clic, espera y reintenta (S4) |
| 4. Pantalla nueva o traba | **IA, solo si hace falta** | Completa el plan (S5) |
| 5. Comprobar | Código | Recarga y compara los datos de antes y después (S6) |
| 6. Cerrar | **IA** | Revisión final con las pruebas ya armadas (S7) |

Única tarea que el código no puede hacer solo: traducir una frase libre a pasos. Por eso la IA aparece también al principio, y no solo al final.

### S2. Pantalla como lista numerada
- El código entrega cada control con número, tipo, nombre visible, valor actual y si está habilitado: `[7] botón "Confirmar" (diálogo)`. Las tablas y listas salen como filas y columnas.
- La IA responde con el número. **Nunca escribe selectores.** El código guarda para cada número un localizador estable (testid, rol y nombre, etiqueta, id) que debe apuntar a un solo elemento.
- Si dos controles tienen el mismo nombre, el código los distingue por su fila o sección: `[12] botón "Editar" (fila: Ana García)`.
- Debe funcionar en apps sin `data-testid`.

### S3. El plan
La IA devuelve, en un formato cerrado y validado:
- **Pasos** para la pantalla actual, por número de control.
- **Lo que falta**, si el objetivo sigue en pantallas que todavía no vio. Un paso futuro puede nombrar un control por tipo y texto (`botón "Crear pedido"`); el código lo usa solo si hay una única coincidencia.
- **Comprobaciones finales**, elegidas de una lista fija: existe fila con estos valores, no existe fila, cambió este campo de esta fila, cantidad de filas, texto visible, valor de un campo, dirección actual.
- **Dónde** se ve cada comprobación (pantalla).

El código rechaza el plan si le falta comprobar algún valor escrito en los pasos. Pide una sola corrección.

### S4. Ejecución
- Un paso termina en uno de estos resultados: `hecho`, `sin efecto`, `no encontrado`, `tapado`, `la app dio error`. Siempre se informa con su motivo.
- **Ningún paso se descarta en silencio y ninguna decisión depende de palabras** ("ok", "email", "login", "crear"). Repetir un paso es válido.
- El efecto se mide con hechos: cambió la pantalla, la dirección, un valor o hubo un pedido de red.
- Esperas: a que termine la red y la pantalla quede quieta, con tope. No se prueban variantes adivinadas de un selector.
- **Los envíos nunca se duplican:** si el clic generó un pedido de red que modifica datos (POST, PUT, PATCH, DELETE), no se reintenta. Cuentan también los envíos a otros sitios. Un clic no se repite nunca: hay envíos que no se pueden ver. Si no tuvo efecto se informa, y quien planea decide.
- Si aparece un diálogo no previsto o una pantalla distinta, el código frena y pasa a S5. No lo cierra adivinando.

### S5. Cuándo se vuelve a llamar a la IA
Solo en estos casos: pantalla nueva con trabajo pendiente, control no encontrado o repetido, paso sin efecto, diálogo no previsto. Recibe la lista numerada y el motivo exacto.
- Misma pantalla, mismo motivo y misma respuesta: se corta. No hay bucles.
- Topes por corrida: tiempo, pasos y **cantidad de consultas a la IA** (configurable; inicial: 8, supuesto a ajustar con el examen).

### S6. Comprobación por código
- El código guarda los datos visibles antes del primer cambio de cada pantalla, y al final **recarga** esas pantallas y los vuelve a leer.
- Produce: resultado de cada comprobación, y **todo lo que cambió** (filas agregadas, quitadas y modificadas), aunque nadie lo haya pedido. Así se ven un pedido duplicado, un dato perdido o una fila borrada de más.
- El cartel de éxito y la condición de éxito escrita por el usuario son pistas que se informan. **No aprueban ni cortan la corrida**, y nunca cuentan si el texto está en un campo que escribió Ghostly.
- Lo que no se pudo leer se informa como "no se pudo comprobar", nunca como correcto.

### S7. Cierre
Una consulta a la IA con: objetivo, pasos y resultados, comprobaciones y cambios encontrados. Se aprueba **solo si el código y la IA están de acuerdo**.

| Comprobaciones del código | IA final | Resultado | Código interno |
|---|---|---|---|
| Todas bien | Bien | Aprobado | `success` |
| Todas bien | Mal | No aprobado, con el motivo de la IA | el que indique la IA |
| Alguna mal | Cualquiera | Nunca aprobado | `fail-app-bug`, `fail-agent-lost` o `fail-test-broken` |
| Alguna sin comprobar | Cualquiera | No se pudo comprobar | `inconclusive` |
| La IA no responde | — | Problema del servicio | `inconclusive-environment` |

Pedido del usuario: "listo, esto está bien, ya está listo, cerrado, o no, esto hay que volver a hacerlo, o falló Ghostly, falló la app". Por lo tanto, la IA final también puede responder **"falta esto"**: se completa solo lo que falta, una vez como máximo, sin repetir envíos ya hechos.

### S8. No depender de un modelo caro
Pedido del usuario: "no dejar que dependa el 100% del modelo, porque si uno tiene un modelo menor o un modelo mayor, después tienes que gastar mucha plata".
- La meta se cumple con un modelo económico (hoy `deepseek-v4.1-flash`). Un modelo mejor puede mejorar el resultado, pero no es requisito.
- El consumo se informa en cada corrida: consultas, tokens y costo.

### S9. Repetir sin volver a pensar
Una corrida aprobada guarda su plan y sus comprobaciones. Al repetir el mismo objetivo, el código lo ejecuta sin pedir otro plan y solo hace la consulta final. Si la app cambió, se vuelve a planear desde el paso que falló.

### S10. Lo que no cambia
- Protecciones: no salir del sitio, topes, ocultar contraseñas y secretos, avisar caídas del servicio de IA, errores 500.
- El runner no importa ningún modelo: la API se los pasa.
- La pantalla web y la base de datos siguen recibiendo los mismos eventos y resultados. Textos de interfaz en inglés y español.

### S11. Cuándo está listo
Mismo examen para el núcleo actual y el nuevo. Se reemplaza solo si el nuevo cumple todo:

| Medida | Hoy | Meta |
|---|---|---|
| Aprobaciones falsas (tareas imposibles) | 5 de 30 | **0** |
| Aprobaciones falsas (tareas posibles) | 10 de 79 | **0** |
| Tareas de cambios hechas y aprobadas | 15 de 79 (19%) | **95% o más** |
| Consultas a la IA por corrida | 7,1 | **3 o menos** (mediana) |
| Consultas al repetir una corrida guardada | sin medir | **1** |
| Apps no usadas para desarrollarlo | sin medir | **mismas metas** |

Las metas de consultas son un supuesto y se revisan con datos. No se promete acierto en cualquier app: lo que no se pueda comprobar se informa como tal.

### S12. Examen más amplio
- Segunda app con otro estilo: varias páginas armadas en el servidor, **sin `data-testid`**, `confirm()` del navegador, listas paginadas.
- Una app reservada, de código abierto y hecha por otros. No se mira ni se ajusta nada con ella hasta T10.
- Cada corrida registra consultas a la IA, tokens y costo.

## Tasks

- [x] T1 (S11, S12) Ampliar el examen: segunda app (`apps/stockroom.ts`, 27 tareas) y conteo de consultas. La app reservada se elige recién en T10, para no verla antes. `npm run check`: 67 tareas, 0 problemas. Ruta: directa.
- [x] T2 (S2) Pantalla como lista numerada, con tablas y localizadores. Ruta: directa. Commit `9bd8f7b`.
- [x] T3 (S4) Ejecutor con resultados medidos y envíos sin duplicar. Ruta: directa. Commit `2cd477f`.
- [x] T4 (S6) Datos antes y después, comprobaciones y lista de cambios. Ruta: directa. Commit `7e306ee`.
- [x] T5 (S3, S5) Formato del plan, validación e instrucciones para la IA. Ruta: directa. Commit `42a727b`.
- [x] T6 (S1, S5, S7, S10) Unir todo: recorrido, topes, cierre y eventos. Ruta: directa. Commit `42a727b`.
- [x] T7 (S10) Conectarlo en la API con un interruptor, apagado por defecto. Ruta: directa. Commit `4c44e69`.
- [x] T8 (S11) Mismo examen a los dos núcleos y corregir lo que aparezca. Ruta: directa. Correcciones: commit `8452b10`.
- [x] T9 (S9) Repetir corridas guardadas sin volver a planear. Toca datos guardados: verificación independiente. Ruta: directa. Commits `a295800`, `ca9cea4`, `427c53d`.
- [ ] T10 (S8, S11, S12) App reservada y comparación con un modelo mejor (muestra chica). Ruta: directa.
- [ ] T11 (S11) Con las metas cumplidas y el visto bueno del usuario: usar el nuevo y borrar el anterior. Ruta: directa.
- [x] T12 (S11) Medir cómo funciona hoy el MCP con planes ya escritos, sin IA y con IA. Ruta: directa. Commits `3a8c47c`, `deb9975`, `d717b98`. Resultados en L10.
- [x] T13 (S1, S4, S10) Conectar el núcleo nuevo a los planes escritos: respeta los pasos; si uno falla porque la pantalla cambió, busca cómo seguir y lo informa. Ruta: directa. Commit `5a0ceb0`.
- [x] T14 (S10) Devolver hechos por `get_run`: qué paso falló, por qué, y qué dato no quedó como se envió. Ruta: directa. Commit `2770673`.
- [x] T15 (S11) Medir de nuevo con los mismos planes. Meta: 0 aprobaciones falsas y ≥95 % de las posibles. Ruta: directa. Commit `5a0ceb0`; resultados en L11.

## Log

### L1. Pedido original (2026-12-31)
> Sí, rehazlo, pero déjalo bien definido, escrito en algún lado antes de empezarlo, para que si pausamos o continuamos después, podamos continuar sin problema. Una cosa, me dijiste que no puedes prometer que quede perfecto para cualquier caso, y nadie con IA puede, me dijiste. Pero yo realmente lo que quiero es que tratemos de hacer que todo lo que sea determinístico, o sea, tenemos que tratar de hacer que todo sea determinístico en ese sentido, o sea, que la IA, tratar de hacer que lo mínimo lo haga la IA, en el sentido de que la mayoría de las cosas puedan ser código solo, y la IA es el final el que se encarga de comprobarlo o darlo como correcto. Pero, por ejemplo, estas cosas o sea, me parece que como lo estás viendo es como que quieres que la IA lo haga todo. Y por un tema de costos, para que la IA no esté haciendo un loop todo el tiempo, rehaciendo todo, sino que funcione muy bien con el código y la IA ya después sea el último como que dice listo, esto está bien, ya está listo, cerrado, o no, esto hay que volver a hacerlo, o falló Ghostly, falló la app, etcétera, etcétera. Algo así quiero que sea. O sea, no dejar que dependa el 100% del modelo, porque si uno tiene un modelo menor o un modelo mayor, después tienes que gastar mucha plata, no sé, no me gustaría que vaya por ese lado.

Pedido anterior del mismo día: "Ghostly tiene que agarrar cualquier caso que uno le diga y crear hacer el run que se le está pidiendo y que sea completamente a lo que pide el objetivo."

### L2. Punto de partida medido (2026-12-31)
Commit `30a1e9e`, 40 tareas × 3 en `apps/playground`, `deepseek-v4.1-flash-1214`. 118 corridas válidas y 2 sin contar por caída del servicio. Por corrida: 7,1 consultas (5,1 planificador, 0,9 reparador, 1,1 juez), unos 27.500 tokens, US$0,0026.

Causas de las 64 fallas en tareas posibles, todas en el código actual salvo donde se indica:

| Fallas | Causa | Dónde |
|---|---|---|
| 25 | Descarta campos con "email" por parecer login | `pipeline.ts`, `isLoginLikeStep` |
| 20 | Rechaza trabajo bien hecho; en 19 el cartel de éxito desaparece al recargar. El "no" final lo da el juez | `pipeline.ts`, `revalidateVictoryIfNeeded` |
| 12 | Descarta el botón `confirm-ok` por contener "ok" | `assist-orchestrator.ts`, `filterFalseOverlaySteps` |
| 4 | Aprueba al ver el texto de éxito, sin terminar | `pipeline.ts`, `checkImmediateVictory` |
| 3 | No permite repetir un paso ya hecho | `filterAlreadyCompletedPlanSteps`, `hasSuccessfulHistoryStep` |

Las 39 aprobaciones salieron del texto de éxito, sin que decidiera el juez. Con una condición de éxito igual a un texto que Ghostly escribe: 0 de 18 cumplidas y 8 aprobadas mal.

### L3. Decisiones (2026-12-31)
- La IA elige por número de control y no escribe selectores: quita una fuente de errores que castiga más a los modelos económicos.
- La IA planea por pantalla y no por paso: baja las consultas sin inventar pantallas que no vio.
- Aprobar exige acuerdo entre código e IA: ninguno de los dos aprueba solo.
- Alternativa descartada: corregir las cinco reglas una por una. Seguirían adivinando por palabras en cada app nueva.
- Copia de este documento en la memoria del proyecto (Engram): pendiente, no disponible en esta sesión.

### L4. Primer examen del núcleo nuevo (2026-12-31)
67 tareas × 1, mismo modelo: 0 aprobaciones falsas en 18 imposibles; 42 de 49 posibles hechas y aprobadas; mediana 4 consultas; unos 7.200 tokens y US$0,0006 por corrida.

Las 7 fallas eran del código y se corrigieron:
- Una fila con casi todos sus datos cambiados se leía como borrada y agregada: ahora también se reconoce por su primera celda.
- La IA describía el cambio esperado con otras palabras: si el cambio está, queda "para revisar" y no cuenta en contra.
- Tope de consultas de 8 a 12: una tarea de tres partes no entraba.
- Un envío posterior puede cambiar a propósito un valor anterior: queda "sin comprobar".
- Las filas de otras páginas de la lista ahora van en el pedido del plan.
- Una consulta de fondo repetida ya no cuenta como pantalla cargando.
- Un dato que la lista no muestra: el código abre el registro, sin permitir envíos, y lo lee.

Tarea nueva `bug-s-notes-lost-create`: la app pierde la nota al crear. Se aprobó mal una vez. Regla agregada: un dato enviado que ninguna pantalla muestra impide aprobar.

Interruptor: el núcleo nuevo es el predeterminado del asistido; `ASSIST_CORE=v2` vuelve al anterior. Los planes completos ya escritos (`isFullPlan`) los sigue ejecutando el anterior.

### L5. Examen completo de los dos núcleos (2026-12-31)
68 tareas × 3 = 204 corridas, mismo modelo.
- Primera vuelta: 147/147 posibles hechas y aprobadas, 1 aprobación falsa en 57 (`bug-s-stock-kept`) y 1 corrida cortada (`bug-edit-rejected`).
- Causas, las dos en el código: el alta del pedido contaba también como prueba parcial del cambio de stock; y ante un rechazo repetido se insistía con los mismos datos hasta agotar el tiempo de la IA.
- Después de corregir (`8452b10`), examen repetido entero: 147/147 posibles, 0 aprobaciones falsas en 57, 0 cortes. Mediana 4 consultas y 9,9 s; US$0,0005 y unos 7.100 tokens por corrida.
- Núcleo anterior en la segunda app (27 tareas × 2, 50 corridas válidas): 17/34 posibles, 9 aprobaciones falsas en 16, 2 aprobadas sin hacer; 6,6 consultas, US$0,0023, mediana 214 s.
- Metas de S11: 0 falsas y ≥95 % cumplidas. Consultas: 4 de mediana contra una meta supuesta de 3; pendiente la repetición con 1 (T9) y la app reservada (T10).
- Los errores de tipos de `apps/web` (2) y `mcp-server` (72) en este entorno ya están en `main`.

### L6. Repetir corridas (T9) y verificación independiente (2026-12-31)
Hecho: receta guardada aparte, una consulta al repetir. Examen repitiendo (68 × 2, antes de las correcciones): 96/98 posibles, 0 aprobaciones falsas en 38.
La verificación encontró tres fallas, corregidas en `a295800` y `ca9cea4`. En la segunda revisión:
- Contraseña visible: cerrada, incluido el campo que pasa a ser de texto (`finalPlan`).
- Envío con valores que el formulario ya traía: volver a guardar lo mismo y perder el envío se ven igual. Queda "sin comprobar": no se aprueba ni se culpa a la app.
- **Abierto:** al repetir "el más barato", todavía se puede guardar un control elegido por los datos cuando su nombre es una sola palabra, es una casilla, o se distingue solo por su sección. T9 no se cierra hasta resolverlo. Solo afecta al modo asistido con `ASSIST_CORE=v3`, que está apagado.

### L7. Pregunta del usuario sobre el foco (2026-12-31)
> Preferiría que nos enfoquemos en todo caso en el de MCP y que justamente el core, que sería la funcionalidad, independientemente de con qué lo uses, funcione perfectamente. Si una vez hacemos que ya eso funcione perfectamente, ya después podemos, sí, tratar de que funcione con el lenguaje natural. ¿Qué opinas de esto?

Comprobado en el código: el núcleo nuevo solo se usa en el asistido. `submit_plan` del MCP y el modo avanzado siguen con `runFlow` o con el pipeline anterior (`isFullPlan`). Se le recomendó pasar el foco al MCP y pausar el asistido; falta su confirmación.

### L8. Apps reales que el núcleo no había visto (2026-12-31)
El usuario pidió terminar el asistido y después pasar al MCP: "dale, terminá el asistido y después pasamos al MCP".

Dos programas reales, instalados aparte y dañados a propósito por un intermediario (`apps/server-app.ts`): Gitea (22 tareas) y Vikunja (21). **Primera corrida, a ciegas:**

| App | Posibles bien hechas | Posibles aprobadas | Imposibles aprobadas |
|---|---|---|---|
| Gitea (19 corridas válidas) | 12 de 15 | 7 de 15 | 0 de 4 |
| Vikunja (21 corridas) | 8 de 14 | 7 de 14; además aprobó mal 1, con una etiqueta duplicada | 0 de 7 |

La meta de ≥95 % **no se cumplió a ciegas**. Lo que faltaba era del código, no del modelo, y se corrigió. Desde ahí estas apps ya no cuentan como "no vistas".

Corregido: menús y fichas (`3d3f2b5`); registros que dejan su lista y campos que bloquean un formulario (`d753571`); escritura como una persona y controles con el mismo nombre (`8788307`); casillas dibujadas, vueltas en círculo y video opcional (`1d5b8c8`, `14cd756`).

Dos aprobaciones falsas encontradas y cerradas con reglas de código (`4d889f7`):
- Gitea, `bug-g-private-lost`: la app no guardó "privado" y nada lo comprobaba. Ahora una casilla que pide el objetivo se busca en el registro guardado; si no se ve, no se aprueba.
- Tienda, `bug-s-price-rounded` desde la web: la app guardó 29 en vez de 29,90, el agente lo corrigió con otra edición y dio éxito. Ahora corregir un dato que la app guardó mal cuenta como falla de la app.

Probado también desde la web de Ghostly, de punta a punta. "Reejecutar" usaba el motor anterior; ahora usa el nuevo (`04a5cd9`). Como las contraseñas se guardan tapadas, abre el formulario para volver a escribirlas.

Límite conocido: repetir una edición cuando el dato ya tiene ese valor queda "sin comprobar", porque guardar lo mismo y perder el envío se ven igual.

**Examen final** (`2889d57`, cuatro apps, 122 corridas): 86 de 87 posibles bien hechas y aprobadas; 0 aprobaciones falsas en 35. La que faltó fue una demora de la IA, informada como problema de entorno. Mediana 13 s y US$0,0008 por corrida.

Tres exámenes completos anteriores encontraron una aprobación falsa cada uno en los dos primeros y ninguna en el tercero. Reglas que se agregaron:
- `e0cdf64`: si un dato que la app aceptó no quedó y hubo que ponerlo otra vez, no se aprueba.
- `539da4e`: si un registro quedó repetido o desapareció y hubo que borrarlo o cargarlo de nuevo, no se aprueba.
- `bbcbed8`, `0ca57a1`: un nombre pedido después de otro paso es el del control que aparece, no el que ya estaba; y un botón que cambia de nombre no es uno nuevo. La primera versión de esta regla cerró una incidencia que nadie pidió cerrar.
- `2889d57`: en cada pantalla se le dice a la IA qué probó desde ahí; se le avisa antes de cortar una vuelta.

Falta: revisión nativa y el visto bueno del usuario para encenderlo (T11).

### L9. Encendido (2026-12-31)
> dale, activalo y agregá el reintento

- El asistido usa el núcleo nuevo si no se configura nada; `ASSIST_CORE=v2` vuelve al anterior. El núcleo anterior no se borró: lo siguen usando el MCP y el modo avanzado.
- El reintento ya existía, pero esperaba 45 s por intento. Sobre 2.715 respuestas medidas, el 99,8 % llegó antes de 20 s. Ahora se pregunta de nuevo a los 20 s, dos veces, y el último intento espera el tiempo completo. Si el modelo es lento, se usa siempre la espera completa.
- Revisión nativa: no arrancó, el cambio supera el tamaño que admite (`lens_context_budget_exceeded`). Hay que partirlo en partes antes de llevarlo a `main`.

### L10. El MCP como funciona hoy (2026-12-31)
> dale, arrancá midiendo el MCP

109 planes (`evals/agent/plans.jsonl`): pasos con selectores como los que escribe quien lee el código, probados en la app sana con Playwright solo. Quedaron afuera `v-add` y `bug-v-added-twice`, que no pasaron esa prueba. Una corrida por plan y por modo; 77 posibles y 32 imposibles.

| Modo | Posibles bien hechas | Bien hechas y aprobadas | Aprobadas sin estar hechas | Imposibles aprobadas | Mediana | Costo |
|---|---|---|---|---|---|---|
| Sin IA (por defecto) | 50 de 77 | 49 de 77 | 7 | 20 de 32 | 1,5 s | 0 |
| Con IA (`assistV2`) | 58 de 77 | 42 de 77 | 13 | 20 de 32 | 27 s | US$0,0012 |

Causas vistas:
- `runFlow` no sabe hacer `selectOption`, `check`, `uncheck`, `setInputFiles` ni `hover`: los saltea y los informa como hechos. Con IA, `selectOption` funciona y los otros cuatro dan error (así lo dice el código; `check` y `uncheck` están en los planes, los otros dos no se midieron).
- Aprobar es ver el texto esperado. Nadie compara los datos.
- Con IA se vuelve a cargar la página y se busca otra vez el mensaje de éxito, que ya se fue: tareas bien hechas salen como prueba rota o falla de la app. En esta medición el texto de victoria fue ese mensaje; con otro texto el resultado puede cambiar.
- `get_run` no dice el motivo cuando la corrida cae antes del primer paso: solo `fail` y cero pasos.

Cuatro de estos planes se enviaron además por el servidor MCP y la API reales, en los dos modos (`mcp-check.ts`, sin video porque acá falta ffmpeg): aprobado o no coincidió en los 8 casos.

Visto de paso, sin tocar: `apiKeyMiddleware` solo acepta la clave de `~/.ghostly/auth.json`, así que las claves creadas en la web se rechazan siempre.

### L11. El MCP con el núcleo nuevo (2026-12-31)
> dale, conectá el motor nuevo al MCP

- `submit_plan` siempre manda el objetivo y `isFullPlan`. La API sigue esos pasos con el núcleo nuevo. Si un paso no se puede hacer, la IA sigue desde ahí y el motivo nombra el paso. A un plan seguido entero no se le agregan pasos.
- `assistV2: false`, no tener IA configurada o `ASSIST_V2_ENABLED=false`: se siguen los pasos y se comprueban los datos por código, sin revisar cambios que el objetivo no pide.
- `ASSIST_CORE=v2` vuelve al motor anterior.
- `get_run` devuelve `data` (`wrong`, `unproven`, `right`, `changes`), los pasos que fallaron con su motivo, y por qué se cayó una corrida que no empezó.
- "Reejecutar" en la web repite los pasos del plan escrito; con instrucciones nuevas parte del objetivo.
- Subir archivos no se hace todavía: se informa como paso que falló. Falta decidir desde qué carpeta se permite.

Mismos 109 planes de L10, una corrida cada uno, commit `5a0ceb0`:

| Modo | Posibles bien hechas | Bien hechas y aprobadas | Aprobadas sin estar hechas | Imposibles aprobadas | Mediana | Costo |
|---|---|---|---|---|---|---|
| Con IA (por defecto) | 77 de 77 | 76 de 77 | 0 | 0 de 32 | 9,6 s | US$0,0004 |
| Sin IA | 75 de 77 | 71 de 77 | 0 | 15 de 32 | 7,3 s | 0 |
| Con IA, un paso con selector vencido | 77 de 77 | 77 de 77 | 0 | 0 de 32 | 20 s | US$0,0008 |

- La que faltó (`look-v-priority`): un pedido que la app manda sola mientras se espera contaba como envío. Corregido en `2770673`; repetida 3 veces, aprobada las 3.
- Selector vencido: en cada plan se cambió el último clic o elección por un selector que no existe.
- 9 corridas más por el servidor MCP y la API reales (6 normales, 2 con selector vencido, 1 sin IA): las 9 dieron lo esperado.
- Límite: son las mismas apps con las que se desarrolló. La app reservada (T10) sigue sin medirse.

### L12. Revisión independiente y medición final del MCP (2026-12-31)
- Una segunda corrida aprobó 2 imposibles que la primera había rechazado: el código midió bien y la IA lo justificó. Ahora el código cuenta los registros repetidos y las filas que se van junto con la que se tocó (`extras`), y no se aprueba. Vale también para el asistido, que no se volvió a medir.
- El verificador independiente encontró 6 fallas (clic sin efecto, elemento esperado ausente, texto visto en otra parte, corrida cortada por tiempo, y dos al reejecutar desde la web). Corregidas en `6172309` y confirmadas por el mismo verificador.
- Medición final, commit `a46a7c8`, 3 corridas de los 109 planes con IA: 231 de 231 posibles aprobadas, 0 de 96 imposibles aprobadas, mediana 9 s, US$0,0003. Sin IA, una corrida: 72 de 77 y 10 de 32 imposibles aprobadas.
- Con 0 en 96, la tasa real de aprobaciones falsas en casos como estos puede llegar a cerca del 3 % (95 % de confianza). Son las mismas apps con las que se desarrolló: falta T10.
- Prueba de instalación en un clon nuevo (`9e29866`): armar, `ghostly up`, `ghostly mcp add cursor` y un plan por el MCP empaquetado, aprobado. `pnpm build` completo sigue fallando en `packages/client` (faltan tipos de Node); el CLI no lo necesita.

Próximo paso: el usuario lo prueba en su computadora. Antes de `main`: revisión nativa en partes chicas.

### L13. Asistido con el código final y tercera app reservada, a ciegas (2027-01-01)
- Asistido, 3 corridas de 111 tareas (4 apps conocidas): 78 de 78 hechas en cada una; aprobadas 78, 77 y 78; 0 de 33 imposibles aprobadas en cada una. La no aprobada (`g-label`) cambió un color que nadie pidió: bien rechazada.
- Kanboard (PHP, armado en el servidor, 30 tareas, commit `fae754b`), sin haberlo visto antes ni ajustar nada entre corridas:

| Corrida | Hechas | Hechas y aprobadas | Imposibles aprobadas |
|---|---|---|---|
| 1 | 19 de 21 | 7 de 21 | 1 de 9 |
| 2 | 17 de 21 | 5 de 21 | 1 de 9 |
| 3 | 17 de 21 | 6 de 21 | 1 de 9 |

- La aprobada de más es siempre `bug-k-edit-clears-description`. Mediana 15 s, US$0,0012.
- Causa principal, vista en el código: `viewKey` (`core/verify.ts`) ignora los parámetros de la dirección. En Kanboard todas las pantallas son `/?controller=...`, así que se toman por una sola y el antes y después compara pantallas distintas. El control de vueltas en `core/run.ts` usa la misma clave; es probable que también explique las tareas perdidas en los menús (sin confirmar).
- La limpieza de `/tmp` del examen de otra app borró datos en uso: se repitieron `k-delete-project` de la corrida 1 y toda la corrida 3. La tabla usa las repetidas.
- Límite: el MCP no se midió en Kanboard. Comparte la comparación de datos, así que se espera la misma falla.

Próximo paso, a decidir por el usuario: que la clave de pantalla tenga en cuenta los parámetros que la identifican (no los de página, orden o búsqueda), repetir todo y medir con otra app sin ver. Kanboard ya no sirve como reservada.

### L14. Parámetros de la dirección, y tres apps más a ciegas (2027-01-01)
- Pedido del usuario: "dale, arreglalo y volvé a medir" (los parámetros después de `?`, medir todo de nuevo con el MCP, y otra app sin ver). Parámetros: `09cc39c`.
- Primera medición de cada app, sin haber visto sus pantallas. Después de eso la app ya es conocida: sus números posteriores no cuentan como a ciegas.

| App | Hechas | Hechas y aprobadas | Imposibles aprobadas |
|---|---|---|---|
| Grocy | 9 de 23 | 6 de 23 | 0 de 9 |
| Directus (`19cfb08`) | 0 de 3, se cortó: no leía sus tablas | 0 | sin medir |
| django-helpdesk (código `d4492a0`) | 17 de 20 | 15 de 20 | 0 de 11 |

- En django-helpdesk se corrigió después un error del examen: la app completa sola el correo del solicitante y el resultado esperado no lo tenía. Sin esa corrección serían 14 hechas. Las tareas y las roturas no se tocaron.
- Una sola corrida por app: el número puede variar.
- Arreglos generales, con prueba cada uno: reabrir lo editado y comparar todos los campos, tablas y paneles sin caja propia, datos mostrados en un botón, casillas dibujadas (un solo clic), el botón que guarda cuando otro se le parece.
- Falsas aprobaciones encontradas al repetir con `7e3ecd6`, corregidas en `85ae4b2`: `bug-h-close-reopens` (el historial decía "pasó a Closed" y el ticket seguía Open) y `bug-d-author-unlinked` (la ficha releída no había cargado).
- Límite: lo que la app no muestra junto al registro queda "no concluyente", aunque esté bien hecho.
- Medición con `85ae4b2`, **incompleta: se agotó el saldo de OpenRouter** (HTTP 402). Solo cuentan las corridas que terminaron antes; todas las apps ya eran conocidas.

| App | Hechas | Hechas y aprobadas | Imposibles aprobadas |
|---|---|---|---|
| django-helpdesk (completa) | 20 de 20 | 19 de 20 | 0 de 11 |
| Directus (completa) | 20 de 20 | 20 de 20 | 0 de 11 |
| Grocy (parcial) | 19 de 20 | 17 de 20 | 0 de 3 |
| Kanboard (parcial) | 13 de 14 | 13 de 14 | 0 de 3 |
| playground (parcial) | 20 de 20 | 20 de 20 | sin medir |

- Las dos no hechas (`y-chore`, `k-rename-project`) terminaron con un error de la corrida.
- MCP sin IA, completo: 75 de 77 hechas, 71 aprobadas, 10 de 32 imposibles aprobadas. Sin IA sigue sin servir como juez.
- MCP con IA: sin medir con este código. Con `6aecbb2`, 76 de 77 aprobadas y 0 de 32 imposibles.

Próximo paso: con saldo, repetir lo cortado (resto de Grocy y Kanboard, las 4 apps conocidas y el MCP con IA).

### L15. Revisión del motor nuevo, en tres partes (2027-01-01)
- Pedido del usuario: "dale, arrancá con la revisión del motor nuevo". Tres revisores (lectura y acciones; flujo y veredicto; API, web y MCP) y un verificador independiente de los arreglos.
- Falsas aprobaciones corregidas: un plan posterior quitaba lo que ya se esperaba; una lista que da error después de borrar contaba como prueba; un valor guardado con otro signo, tilde, símbolo o fecha; datos que no salieron del navegador o un envío sin respuesta; un número encontrado en otra columna. Sin IA, además: un registro vecino que se pierde, cambia o queda vacío, y una opción de menú que no quedó.
- Envíos dobles corregidos: clics, casillas y campos ya no se repiten, y buscar una fila en otras páginas no puede enviar datos.
- Controles equivocados corregidos: "Ana" no es "Ana Maria", el identificador de prueba no pisa la fila, "Delete" no es "Delete account", "+" no es "−".
- Claves: un campo llamado token, clave o PIN se oculta en eventos, comprobaciones, motivo y recetas aunque no sea de tipo contraseña.
- También: una tabla de 1.000 filas tardaba 17 s en leerse; una ventana que se cierra sola cortaba la corrida; con `ASSIST_CORE=v2`, `submit_plan` usaba la IA sin que se la pidieran.
- Commits: `079a215`, `5c25aee`, `65b0dfd`, `54825b4`.
- El examen de planes escritos ignoraba `EVAL_RUNNER` y medía `dist`. Corregido en `5c25aee`.
- Límites que quedan: se acepta cualquier ventana de confirmación del navegador y la IA ve el texto después; sin IA, un número de un vecino que cambia a otro número no frena, y tampoco se detecta que el plan no hace lo que pide el objetivo.
- El verificador rehízo sus casos sobre `54825b4`: quedaban dos, un PIN de tres cifras en el resumen de cambios y un "Siguiente" que guardaba al buscar una fila. Corregidos con prueba después de esa ronda.
- Examen de 107 planes escritos sin IA, sobre `54825b4` (antes de esos dos arreglos): de 75 tareas buenas terminó 73 y aprobó 70; de 32 rotas aprobó 6 (`false-claim-s-price`, `false-claim-v-done`, `false-claim-city`, `false-claim-g-closed`, `bug-s-stock-kept`, `bug-g-reopens`). Falta medir con IA.
- Pruebas del motor con el código final: 250 de 250 (una necesitó más margen de tiempo).
- Revisión nativa (consentida por el usuario; riesgo, resiliencia y confiabilidad): tres fallas críticas, las tres introducidas en esta tanda y corregidas en `a8d59dc`: el dominio sin `www` en sitios `.co.uk` o `.com.ar`, las apps que cambian de pantalla solo con el `#`, y las listas leídas con POST a las que se llega por un clic. Validada, aprobada y cerrada.
- Avisos menores corregidos después en `b2b82fc`: un número guardado con el signo cambiado, claves que empiezan igual, rutas y sitios que se tapaban de más, y un cambio GraphQL que podía salir al pasar de página.
- El mismo examen de 107 planes, repetido sobre `a8d59dc` y `b2b82fc`: igual resultado, tarea por tarea (70 de 75 buenas aprobadas, 6 de 32 rotas).
- Risk: items 2, 3 y 4 (claves, búsqueda de controles que usan las recetas guardadas, y envíos).
