# F1.7-A — Festivos colombianos: contrato del backend para F1.7-B

## Precedencia del horario de una fecha (regla aprobada)

El horario efectivo de un servicio para una fecha civil se resuelve en este orden. El primero que existe gana:

1. **Excepción del servicio** para esa fecha.
2. **Excepción general del negocio** para esa fecha. Reemplaza el horario de **todos** los servicios, también los que tienen horario semanal propio.
3. **Política de festivos**, solo si la fecha es festivo nacional:
   - `CLOSED`: no se atiende.
   - `NORMAL`: se usa el horario semanal del día.
   - `SPECIAL`: se usan solo las franjas especiales, que reemplazan al horario semanal y nunca se suman a él.
4. **Horario semanal** ordinario.

La política de festivos de un servicio es la suya propia o, si vale `null`, la del negocio. Nunca se hereda de otro miembro de un grupo compartido. Los miembros de un grupo comparten la capacidad, pero cada uno conserva sus franjas y su duración.

Los bloqueos por fecha que ya existían (`ServiceScheduleBlock`) siguen restando sobre el resultado.

## Calendario

`GET /schedule/holidays?year=AAAA` devuelve `{ year, holidays: [{ date, name }] }`. Se calcula sin conexión a ningún servicio externo, según la Ley 51 de 1983 (traslado al lunes) y la Ley 2578 de 2026 (9 de julio, aplicada desde 2026). Si dos festivos caen el mismo día se muestran como una sola fecha con los dos nombres; por ejemplo, el 2025-06-30.

## Endpoints (requieren sesión; el negocio sale siempre del token)

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /schedule/holiday-settings` | — | `{ policy, windows }` |
| `PUT /schedule/holiday-settings` | `{ policy, windows? }` | igual |
| `GET /schedule/items/:itemId/holiday-settings` | — | `{ policy \| null, windows, inherited, effective }` |
| `PUT /schedule/items/:itemId/holiday-settings` | `{ policy \| null, windows? }` | igual |
| `GET /schedule/exceptions?from&to&itemId` | — | `[{ id, itemId \| null, date, closed, windows, reason }]`. Con `itemId` incluye también las excepciones generales. `from` vale hoy por defecto. |
| `POST /schedule/exceptions` | `{ itemId?, date, closed, windows?, reason? }` | 201, la excepción creada |
| `PATCH /schedule/exceptions/:id` | `{ date?, closed?, windows?, reason? }` | la excepción. El alcance (`itemId`) no se puede cambiar. |
| `DELETE /schedule/exceptions/:id` | — | `{ id, deleted: true }`. Se vuelve al horario calculado automáticamente. |

Las franjas son `{ startMinute, endMinute }`, en minutos desde las 00:00 (de 0 a 1440). El inicio debe ser anterior al final y las franjas no pueden superponerse; las contiguas sí se permiten. `windows` es obligatorio con `SPECIAL` o con una excepción abierta. Con cualquier otra política se ignora y se guarda vacío.

## Errores que la interfaz debe mostrar

| HTTP | `code` | Cuándo |
|---|---|---|
| 400 | `INVALID_SCHEDULE_WINDOWS` | Franjas inválidas o superpuestas, `SPECIAL` o excepción abierta sin franjas, o un día cerrado con franjas |
| 400 | `INVALID_DATE` / `SCHEDULE_EXCEPTION_PAST_DATE` | Fecha imposible o pasada |
| 409 | `SCHEDULE_EXCEPTION_DUPLICATE` | Ya existe una excepción para esa fecha y alcance |
| 409 | `SCHEDULE_CHANGE_AFFECTS_RESERVATIONS` | El cambio dejaría reservas abiertas fuera de horario |

`SCHEDULE_CHANGE_AFFECTS_RESERVATIONS` trae `{ total, reservations: [{ id, itemId, itemName, date, startMinute, endMinute, status }] }`, con un máximo de 50 reservas. El cambio **no se guarda** y las reservas no se tocan. El usuario debe reprogramarlas o cancelarlas y volver a intentarlo.

La tienda pública nunca recibe esta configuración: solo los turnos disponibles.
