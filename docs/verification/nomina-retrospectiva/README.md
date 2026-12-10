# Registro retrospectivo de empleados — verificación local

Fecha: 1 de diciembre de 2026. Rama: `correccion-nomina`. Base: `8f773440ebeac3013d5ee6aefa259be0efa73054`.

Corrección local sin commit ni push. PR #6 confirmado abierto y en borrador, hacia `develop`. No se modificaron datos reales ni se crearon migraciones. Las pruebas usaron PostgreSQL 16 desechable, con las migraciones existentes y empleados sintéticos.

## Resultado y causa raíz

El alta retrospectiva ya era aceptada. `createdAt` no era un filtro de elegibilidad. El contrato del 01/11 al 28/11 aparecía en el resumen mensual, pero eso era una vista previa, no dos registros individuales calculados.

| Problema | Causa comprobada | Corrección |
|---|---|---|
| Novedades bloqueadas | Protección válida ante la ausencia de `PayrollRun`, sin acceso directo al cálculo desde el aviso | El aviso abre el panel existente de preparación. La pestaña sigue bloqueada hasta contar con un registro real |
| Incorporación tardía omitida | El panel cargaba sólo registros guardados si el período estaba calculado; la preparación calculaba únicamente períodos `OPEN` | Consultar candidatos por fechas efectivas, ciclo y quincena; crear sólo faltantes también en `CALCULATED` |
| Error al seleccionar Q2 | `POST /payroll/preview` intentaba calcular Q2 sin el IBC y fondo de solidaridad persistidos de Q1 | Consultar candidatos antes del cálculo; indicar expresamente que falta Q1, manteniendo el requisito financiero |
| Contratos parciales | Algunas selecciones usaban el mes completo o no filtraban ciclo/fechas | Reutilizar los límites de período existentes para seleccionar contratos; mantener intacto el cálculo de días |
| Guardado de novedades con días erróneos | El editor leía `usedParameters.workedDays` y caía en 30; el dato real está en `PayrollRun.workedDays` | Inicializar el formulario con los días persistidos: 15 y 13 en este caso |
| Consultas de candidatos por HTTP | El DTO validaba números pero recibía cadenas de la query | Transformar los campos numéricos antes de su validación |

La pantalla utiliza estado y efectos de React, no React Query. Se conserva la recarga de empleados, períodos y resumen tras mutaciones, se ignoran respuestas de ciclos obsoletos y la edición utiliza el período del registro individual seleccionado. Los errores HTTP siguen siendo visibles; no se convierten en listas vacías.

## Versiones y entornos

- Al inicio, 3000/3001 y 3100/3101 estaban activos. El frontend habitual apuntaba a `http://192.168.100.21:3001`. El frontend de 3100 era una copia aislada. Su `nomina/page.tsx` y el de la rama tenían el mismo SHA-256: `28609CFD11332170715B507281B1605C8B724653F89A763B4AEE89379727A7F7`.
- No se obtuvo confirmación del usuario sobre la URL exacta de su prueba. Un intento de comparación del entorno habitual terminó en autenticación expirada; no constituye una reproducción válida de ese entorno. Al retomar, ambos pares originales estaban detenidos. No se reiniciaron ni se escribieron datos en sus bases.
- El problema fue reproducido desde Chrome en una copia aislada del código `8f77344`, y volvió a comprobarse en 3300/3301 con ese mismo código y PostgreSQL desechable. La corrección se validó en 3200/3201.
- La fecha del navegador se fijó al 30/11/2026. La matriz establece explícitamente `Employee.createdAt` sintético para probar altas anteriores al mes, el 16/11 y el 30/11. El alta real realizada por formulario también se probó al retomar el 01/12, con el mismo contrato retrospectivo.

No se atribuye el reporte original a una compilación del usuario que no pudo identificarse. Sí está demostrado que el defecto existe en la base del PR.

## Comportamiento por estado

| Estado de la quincena | Incorporación de un empleado sin registro | Novedades | Pago |
|---|---|---|---|
| Sin período / `OPEN` | Preparación explícita crea los registros faltantes | Después del cálculo | Confirmación existente de contabilización y pago |
| `CALCULATED`, incluso parcial | Preparación explícita añade sólo faltantes; no recalcula los anteriores | Editable para registros existentes | Conserva los identificadores individuales |
| `POSTED` | Complementaria individual con confirmación explícita, reutilizando el mecanismo existente | No editable | Registro complementario pendiente, pagable por el procedimiento existente |
| `CLOSED` | Impedimento específico de regularización autorizada | No editable | Se conserva el bloqueo del período cerrado |
| Q2 sin Q1 aplicable persistida | Indicación de calcular primero Q1 | No se habilita sobre un registro inexistente | No se simula un registro pagable |
| Empleado archivado | No es candidato a nuevos cálculos | Se conservan las protecciones | No se eliminan sus registros ni pagos históricos |

El backend ya tenía una ruta complementaria que admite períodos cerrados, pero el flujo de pagos rechaza `CLOSED`. No se habilitó ese recorrido desde esta corrección ni se reabrieron períodos. Una regularización de un período cerrado requiere definir y autorizar el procedimiento financiero correspondiente; quedó fuera de esta intervención.

La preparación y la contabilización se coordinan mediante bloqueo de la fila del período. La creación de faltantes usa `createOnlyIfMissing` y la unicidad existente; no cambia a `upsert` cuando dos solicitudes compiten.

## Caso reportado, generación y pago

Salario mensual: $1.905.750. Ingreso: 01/11/2026. Salida: 28/11/2026. Ciclo: quincenal. Cargo mostrado: Pasante.

| Quincena | Días persistidos | Neto | PayrollRun | PayrollPayment |
|---|---:|---:|---|---|
| Q1 | 15 | $1.001.193 | `f7b7e5b1-2653-4d0e-ac33-ebd3c6bbc465` | `5345f8b1-36a3-41cf-a155-af2c02c7804b` |
| Q2 | 13 | $867.700 | `cccb759f-7739-436a-aa08-110015435e2f` | `c06fae89-f36b-4d6c-82ec-6131fb879d94` |

Neto mensual: $1.868.893. Costo empresa: $2.734.405. Las vistas previas individuales son idénticas a las de `8f77344` para el mismo contrato y datos. No se tocaron fórmulas, parámetros, bases, redondeos, provisiones, liquidaciones ni mapeos PUC.

El navegador realizó el alta, preparó ambas quincenas, abrió Novedades en cada registro, comprobó 15/13 días, guardó novedades sin cambiar esos valores y confirmó ambos pagos sintéticos. Los dos pagos pasaron de `PENDING` a `PAID` únicamente después de las confirmaciones explícitas. Se conservaron sus IDs y los IDs de sus nóminas; no hubo duplicaciones.

“Pasante” se muestra como cargo del empleado. El modelo y formulario actuales no ofrecen un tipo contractual llamado Pasante; no se inventó una modalidad legal ni una fórmula. Se probó ese cargo con los tipos contractuales existentes.

## Matriz A–M

Todos los casos se ejecutaron con PostgreSQL real y se revisaron desde Chrome en escritorio y móvil. Los registros originales, pagos, conceptos e importes se compararon por identidad y contenido. Los hashes anteriores y posteriores de los registros preexistentes coinciden en los 13 escenarios.

| Caso | Condición | Resultado del empleado incorporado |
|---|---|---|
| A | Alta anterior al inicio del mes | Q1 y Q2 calculadas |
| B | Alta el 30/11 con ingreso 01/11 | Q1 y Q2 calculadas |
| C | Alta posterior al cierre formal de Q1 | Q1 informa cierre; Q2 informa dependencia de Q1 |
| D | Q1 y Q2 ya calculadas | Se añaden ambos registros sin reemplazar los anteriores |
| E | Q1 contabilizada | Complementaria Q1 y cálculo Q2 |
| F | Ambas contabilizadas | Dos complementarias confirmadas individualmente |
| G | Q1 de otros empleados ya pagada | Complementaria Q1; pago anterior intacto; cálculo Q2 |
| H | Salida durante Q2 | Días parciales mediante el mecanismo existente |
| I | Sólo trabajó Q1 | Sólo registro Q1; ausente de candidatos y pagos Q2 |
| J | Sólo trabajó Q2 | Sólo registro Q2; no exige Q1 no aplicable |
| K | Mensual retrospectivo | Un registro mensual faltante |
| L | Ambas quincenas cerradas | Sin registros nuevos; impedimento específico |
| M | Cargo Pasante, ejemplo reportado | Q1 y Q2; mismas reglas de estado y conservación |

En C se eligió un cierre formal para cubrir el caso más restrictivo. La incorporación posterior al fin calendario de Q1 sin cierre formal también está cubierta por B. En los casos de nómina complementaria se comprobaron asientos independientes balanceados; no hubo movimientos nuevos en las preparaciones ordinarias ni movimientos ajenos al procedimiento confirmado.

## Error de consola

Reproducido: `POST /payroll/preview`, cuerpo `{"year":2026,"month":11,"paymentCycle":"BIWEEKLY","installmentNumber":2}`, HTTP 400.

Respuesta: `BIWEEKLY Q2 requires the persisted Q1 IBC and solidarity fund to close the monthly solidarity obligation.`

Se registró el cuerpo HTTP y el stack de consola mediante Chrome DevTools Protocol: `payrollRequest` en `src/lib/payroll/api.ts`, a través del interceptor de consola de Next. La repetición controlada documenta empleado activo, contrato vencido con `isActive=true`, cero registros individuales del empleado, Q1 cerrada y Q2 abierta. La reproducción inicial también ocurrió sin nóminas calculadas.

No se reprodujo un 404 en este escenario. No se afirma que el error aislado visto originalmente por el usuario fuera necesariamente este mismo 400.

## Pruebas

- Backend unitario de nómina: **135/135**.
- Integración PostgreSQL: **42/42**, cinco suites. Incluye 13 casos A–M, dos pruebas de concurrencia, pagos, auditorías avanzadas y liquidación contractual/contable.
- Frontend de nómina: **17/17**.
- TypeScript: backend, backend de pruebas y frontend aprobados.
- Chrome real automatizado con perfil aislado: alta, preparación, novedades, pagos y matriz de estados. Escritorio 1440×1000; móvil 390×844. Sin errores inesperados en la matriz corregida.
- Comparación con la base: vistas previas individuales iguales; lecturas sin mutaciones financieras; mismos IDs antes y después de los pagos confirmados.
- `git diff --check` aprobado. Grafo actualizado con `graphify update .` (AST).

Pruebas nuevas reproducibles en el repositorio: `backend/test/payroll-retrospective.e2e-spec.ts`. Requieren base `*_test` marcada con `SactecTestEnvironment` y semillas de nómina/PUC; rechazan un destino no identificado como desechable.

## Archivos

- `backend/src/payroll/payroll.service.ts`: selección contractual, candidatos, preparación de faltantes y coordinación con contabilización.
- `backend/src/payroll/dto/payroll-payment.dto.ts`: conversión de parámetros numéricos de consulta.
- `backend/src/payroll/payroll.service.spec.ts`: adaptación de las pruebas del procedimiento de preparación y sus mocks transaccionales.
- `backend/test/payroll-retrospective.e2e-spec.ts`: matriz y concurrencia con PostgreSQL real.
- `frontend/app/(app)/nomina/page.tsx`: acceso a preparación, candidatos faltantes, mensajes, complementaria existente, período individual y días guardados.
- `frontend/src/lib/payroll/api.ts`: tipos de días persistidos y candidatos.
- Este informe y salidas de `graphify-out/`. El cambio de `cache/last_query_stamp` ya existía al inicio.

## Evidencias y capturas

Carpeta local: `C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/`.

- [Error original y stack](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/baseline-error-stack.json).
- [Generación por HTTP](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/after-http.json).
- [Conservación financiera e identificadores](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/verified-financial.json).
- [Matriz móvil](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/mobile-matrix.json).
- [Escritorio: pagos completados](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/desktop-both-paid.png).
- [Móvil: Novedades Q2 con 13 días](C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/mobile-Segunda-news.png).
- [Móvil: bloqueo específico de período cerrado](<C:/Users/Viko/Documents/SACTEC-nomina-retrospectiva-2026-12-01/mobile-matrix-L-Primera quincena.png>).

La carpeta contiene además las capturas de cada caso, registros de pruebas y comparación previa al pago. Los archivos privados de conexión y tokens no se incluyeron.

## Estado y límites de entrega

Cambios locales sin staging, commits, push, merge ni despliegue. PR #6 continúa en borrador en `8f77344`. `develop` no fue integrado. No se introdujeron migraciones ni cambios en parámetros legales o fórmulas.

Los procesos de prueba 3200/3201 y 3300/3301 fueron detenidos al terminar. El contenedor PostgreSQL desechable y las credenciales temporales fueron eliminados después de guardar las evidencias. No quedó un entorno de prueba activo.

Pendiente de validación del usuario: la corrección local. No se certificó la URL/compilación exacta del incidente original ni se actualizó el entorno habitual. Los períodos cerrados requieren un procedimiento financiero autorizado aparte. Las capturas móviles corresponden a Chrome con viewport móvil, no a un dispositivo físico.
