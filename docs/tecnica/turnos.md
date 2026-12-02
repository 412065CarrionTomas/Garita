# Turnos

## Persistencia y tiempo

`Shift` guarda empresa, predio, `startsAt` y `endsAt` como instantes UTC, `serviceDate` como fecha local del inicio en la zona IANA de la empresa, estado (`scheduled`, `unassigned` o `cancelled`), creador y datos de cancelación. Un turno de lunes 20:00 a martes 08:00 pertenece al lunes local. La duración admitida es de 1 a 24 horas. El `CLOCK` inyectable determina si el inicio quedó en el pasado y si un turno ya empezó.

`ShiftRound` guarda las rondas del turno. `roundVersionId` queda nulo hasta que HU-10 fije la versión al inicio. `ShiftAssignment` guarda vigilador opcional, intervalo asignado, actor y estado actual. Editar un turno futuro reemplaza la asignación dentro de una transacción, sin registrar una ausencia. Si el inicio ya pasó, editar o cancelar responde `409 SHIFT_STARTED`; la operación queda para la reasignación de HU-44.

## Ventanas esperadas y cobertura

`computeRoundWindows` recibe una fecha local explícita, la franja, la frecuencia y la zona IANA, y produce ventanas UTC con etiquetas locales. El cálculo (`roundWindowsAroundShift`) incluye las ventanas desde la fecha local anterior al inicio, para turnos que empiezan después de medianoche, hasta la fecha local de fin, para rondas que empiezan después de medianoche en un turno nocturno. `windowsForShift` incluye ventanas que terminan dentro del turno, aun si empezaron antes. Debe terminar al menos una ventana para cada turno válido.

`assignWindowsToShifts(windows, shifts)` asigna cada ventana al turno que está activo cuando termina. El fin del turno se incluye: si la ventana termina exactamente con el turno, corresponde a ese turno. Por ejemplo, ante turnos 21:00–01:00 y 01:00–09:00, la ventana 00:00–02:00 corresponde al segundo turno. Una ventana sin turno responsable o de un turno cancelado queda como `notEvaluable`.

`findUncoveredWindows` detecta ventanas que empiezan durante un turno y terminan después cuando ningún turno no cancelado del mismo predio con esa ronda cubre el fin. Es una advertencia previa y no impide guardar. Al crear el turno siguiente (por ejemplo, 01:00–09:00) la ventana puede quedar cubierta y desaparecer del aviso. Con la alineación obligatoria solo puede aparecer en turnos anteriores a la regla.

## Alineación con las rondas

Como cada ventana le toca al turno en el que termina, un borde de turno dentro de una ventana deja al vigilador con menos tiempo que la frecuencia o descarta su trabajo. Por eso:

- **R1, franja divisible:** `validateWindowConfig` exige que la frecuencia divida la duración de la franja (`windowSpanMinutes`; inicio igual a fin es 24 h) y sugiere frecuencias válidas (`suggestedFrequencies`). `computeRoundWindows` conserva el recorte de la última ventana para las rondas anteriores a la regla.
- **R2, bordes alineados:** `misalignedBorders(config, shift)` devuelve los bordes del turno que caen estrictamente dentro de una ventana, con los bordes de esa ventana como sugerencia. `validatePrepared` responde `400 SHIFT_MISALIGNED_WITH_ROUND` (después de `NO_WINDOWS_IN_SHIFT`), así que alcanza a crear y editar turnos y a previsualizar, crear, modificar y extender programaciones. Una programación anterior a la regla no se puede extender hasta modificar su horario.
- **R3, edición de ronda:** si la franja o la frecuencia nuevas hacen que turnos programados alineados pasen a cortar una ventana, `PATCH /rondas/:id` responde `422 SHIFTS_MISALIGNED`; se guarda al reenviar con `allowMisalignedShifts`. No se bloquea porque el turno se valida contra la versión vigente y el bloqueo podría no tener salida.
- **R4, reasignación:** no se bloquea; la respuesta incluye `midWindow` (`roundName`, `label`, `minutesLeft`) si el reemplazo entra a mitad de una ventana que termina dentro del turno; la hora de entrada se toma al minuto (`replacementMidWindow`, compartido con la web). La vuelta se puede validar a mano desde la revisión.
- **R5, vueltas sin turno:** `countWindowsWithoutShift` cuenta, en la planilla, las ventanas todavía no terminadas de las rondas activas que no terminan en ningún turno vigente con esa ronda (`summary.windowsWithoutShift`, `null` con filtro de vigilador). La planilla trae también los turnos del día anterior y del siguiente a la semana, que cubren las vueltas de los bordes; un turno cerrado antes de hora sigue cubriendo hasta su fin, porque ese hueco ya lo cuenta "Para cubrir ahora".
- **R6, superposición:** el estado de cada ventana es por turno y la imputación solo cuenta los registros de la asignación propia; dos turnos superpuestos con la misma ronda tienen que hacer cada uno sus vueltas. El modal de turno lo avisa sin bloquear.

## Restricción de solapamientos

La migración habilita `btree_gist` y crea una exclusión GiST sobre `guardId` y `tstzrange(startsAt, endsAt, '[)')` para asignaciones `active` con vigilador. Los intervalos incluyen su inicio y excluyen su fin, de modo que dos turnos consecutivos sí son válidos. Una asignación sin vigilador no activa la restricción. Cancelar o reemplazar una asignación apaga `active` en la misma transacción que actualiza el turno y libera el rango. El servicio detecta conflictos antes de escribir y transforma la carrera detectada por PostgreSQL en `409 SHIFT_OVERLAP` con el turno en conflicto.

## API

El inicio de ejecución se rechaza con 409 si el predio o su cliente están dados de baja. Los selectores web de vigiladores para turnos y derivación cargan todas las páginas de usuarios activos y con invitación pendiente, mediante los filtros de `GET /usuarios`; excluyen desactivados.

Las rutas tienen prefijo `/api/v1` y requieren autenticación y rol habilitado.

| Método y ruta                                                      | Uso                                                                                                                                                                                                                                                                                               | Respuestas relevantes                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `GET /turnos`                                                      | Lista paginada (`{ items, total }`) con `predio`, `vigilador`, `desde`, `hasta`, `estado` (`programado`, `en_curso`, `finalizado`, `problema`, `cancelado`), `q` por palabras, `orden`, `pagina` y `porPagina`. Un turno cerrado antes de hora y todavía en su franja se informa como `uncovered` | `200`                                                                    |
| `GET /turnos/planilla`                                             | Semana (`semana` = cualquier día, lunes a domingo en la zona de la empresa) por predio, con el resumen `toAssign`, `toCover`, `noShows` y `windowsWithoutShift`                                                                                                                                   | `200`                                                                    |
| `POST /turnos`                                                     | Crea turno, asignación y rondas                                                                                                                                                                                                                                                                   | `201`, `400` si no hay ventanas que terminen dentro, `409 SHIFT_OVERLAP` |
| `GET /turnos/:id`                                                  | Consulta un turno visible                                                                                                                                                                                                                                                                         | `200`, `403` para un vigilador que pide un turno ajeno                   |
| `PATCH /turnos/:id`                                                | Edita un turno antes del inicio                                                                                                                                                                                                                                                                   | `200`, `409 SHIFT_OVERLAP` o `SHIFT_STARTED`                             |
| `POST /turnos/:id/cancelar`                                        | Cancela antes del inicio                                                                                                                                                                                                                                                                          | `201`, `409 SHIFT_STARTED`                                               |
| `GET /mis-turnos`                                                  | Próximos 14 días del vigilador autenticado                                                                                                                                                                                                                                                        | `200`                                                                    |
| `GET /usuarios/:id/turnos-futuros`                                 | Turnos que aún no empezaron, para preparar la desactivación                                                                                                                                                                                                                                       | `200`                                                                    |
| `POST /usuarios/:id/desactivar`                                    | Deriva a un vigilador activo o pendiente, o los deja sin vigilador con `confirmUnassignedCount`                                                                                                                                                                                                   | `201`, `409` si falta la decisión o cambió el conteo                     |
| `GET /predios/:id/impacto-baja` y `GET /clientes/:id/impacto-baja` | Resumen de turnos, programaciones y turnos en curso afectados                                                                                                                                                                                                                                     | `200`                                                                    |
| `POST /predios/:id/baja` y `POST /clientes/:id/baja`               | Baja confirmada con `{ "confirm": true }`                                                                                                                                                                                                                                                         | `201`, `409` si falta confirmación                                       |

`admin` gestiona todos los predios de la empresa; `supervisor` solo los asignados; `guard` consulta exclusivamente `GET /mis-turnos`; `client` no gestiona turnos. El aislamiento por empresa se aplica con `tenantPrisma`.

## Bajas y derivación

Antes de la baja de un predio o cliente, la interfaz obtiene el impacto. El resumen separa turnos que se cancelan (no iniciados, aunque su inicio horario haya pasado), programaciones semanales que terminan y turnos en curso que se cierran. La confirmación cancela los turnos y realiza la baja en una transacción; las ventanas vencidas conservan su estado. Los puertos `WeeklyScheduleTerminationPort` e `InProgressShiftClosurePort` son puntos de extensión para HU-32 y HU-10.

Al desactivar a un vigilador, la API lista turnos futuros. Con `deriveToUserId`, deriva los que no se superponen y devuelve los restantes; el destino puede estar activo o tener la invitación pendiente. Con `leaveUnassigned: true`, la segunda confirmación incluye el número visible en `confirmUnassignedCount`; si el conteo cambió, debe actualizarse la decisión. Los turnos sin vigilador conservan ese estado al terminar y sus rondas no se atribuyen a un vigilador; se pueden asignar antes del inicio como una edición o, si ya empezó, mediante HU-44.

## Puntos de extensión

- HU-10 fija `roundVersionId` al iniciar el turno y cierra turnos en curso por baja.
- HU-32 reemplaza los puertos de terminación y derivación de programaciones semanales.
- HU-44 reutiliza la regla de atribución de ventanas para reasignaciones.
- HU-45 notifica asignación, cambio, reasignación y cancelación.
