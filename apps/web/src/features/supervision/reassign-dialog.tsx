import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  misalignedBorders,
  reassignShiftRequestSchema,
  reassignShiftResponseSchema,
  shiftReplacementsResponseSchema,
} from '@garita/shared';
import { z } from 'zod';
import { apiGet, apiPost, ApiError } from '@/lib/api-client';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { shiftRowSchema, type ShiftRow } from '../turnos/shift-utils';

/** La vuelta que el reemplazo encuentra empezada, la de menos tiempo si hay varias rondas. */
function midWindowAt(shift: ShiftRow, startsAt: number, endsAt: string) {
  const timezone = shift.site.company.timezone;
  return shift.rounds
    .flatMap(({ round }) =>
      round.currentVersion
        ? misalignedBorders(
            { ...round.currentVersion, timezone },
            { startsAt: new Date(startsAt).toISOString(), endsAt },
          )
            .filter((item) => item.border === 'start')
            .map((item) => ({
              roundName: round.name,
              label: item.window.label,
              minutesLeft: Math.round((Date.parse(item.nextBorderUtc) - startsAt) / 60_000),
            }))
        : [],
    )
    .sort((a, b) => a.minutesLeft - b.minutesLeft)[0];
}

export function ReassignDialog({
  shiftId,
  endsAt,
  minutesToSignal,
  open,
  onOpenChange,
  covering,
}: {
  shiftId: string;
  endsAt: string;
  minutesToSignal: number | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  covering: boolean;
}) {
  const [guardId, setGuardId] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [error, setError] = useState('');
  // Respuesta con avisos: el diálogo queda abierto para leerlos y no se puede volver a enviar.
  const [received, setReceived] = useState<z.infer<typeof reassignShiftResponseSchema> | null>(
    null,
  );
  const warningReceived = received !== null;
  const [openedAt] = useState(() => Date.now());
  const selected = startsAt ? Date.parse(startsAt) : openedAt;
  const invalidTime =
    Boolean(startsAt) &&
    (!Number.isFinite(selected) || selected < openedAt || selected >= Date.parse(endsAt));
  const queryClient = useQueryClient();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ['supervision', 'replacements', shiftId, startsAt],
    queryFn: () =>
      apiGet(
        `/turnos/${encodeURIComponent(shiftId)}/reemplazos${startsAt ? `?startsAt=${encodeURIComponent(new Date(startsAt).toISOString())}` : ''}`,
        shiftReplacementsResponseSchema,
      ),
    enabled: open && !invalidTime,
  });
  const mutation = useMutation({
    mutationFn: () =>
      apiPost(
        `/turnos/${encodeURIComponent(shiftId)}/reasignar`,
        { guardId, ...(startsAt ? { startsAt: new Date(startsAt).toISOString() } : {}) },
        reassignShiftRequestSchema,
        reassignShiftResponseSchema,
      ),
    onSuccess: (response) => {
      void queryClient.invalidateQueries({ queryKey: ['supervision'] });
      void queryClient.invalidateQueries({ queryKey: ['turnos'] });
      if (response.warning || response.midWindow) setReceived(response);
      else onOpenChange(false);
    },
    onError: (cause: unknown) => {
      const body =
        cause instanceof ApiError ? z.object({ message: z.string() }).safeParse(cause.body) : null;
      setError(
        body?.success ? body.data.message : 'No pudimos reasignar el turno. Volvé a intentar.',
      );
    },
  });
  const warning =
    minutesToSignal !== null && selected + minutesToSignal * 60_000 > Date.parse(endsAt);
  // R4: la ronda la tiene el turno; con la hora elegida se ve antes de confirmar si parte una vuelta.
  const shift = useQuery({
    queryKey: ['turnos', 'detalle', shiftId],
    queryFn: () => apiGet(`/turnos/${encodeURIComponent(shiftId)}`, shiftRowSchema),
    enabled: open,
  });
  const midWindow =
    received?.midWindow ??
    (shift.data && !invalidTime ? midWindowAt(shift.data, selected, endsAt) : undefined);
  const lateReceived = received?.warning === 'replacement_late';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogTitle>{covering ? 'Cubrir el resto' : 'Reasignar turno'}</DialogTitle>
        <DialogDescription>Elegí quién cubrirá el turno y desde cuándo.</DialogDescription>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            setError('');
            if (invalidTime || (startsAt && Date.parse(startsAt) < Date.now())) {
              setError('Elegí una hora entre ahora y el fin del turno.');
              return;
            }
            mutation.mutate();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="replacement-guard">Vigilador</Label>
            <NativeSelect
              id="replacement-guard"
              required
              value={guardId}
              disabled={isPending || isError || warningReceived}
              onChange={(event) => {
                setGuardId(event.target.value);
              }}
            >
              <NativeSelectOption value="">Elegí un vigilador</NativeSelectOption>
              {data?.map((guard) => (
                <NativeSelectOption key={guard.id} value={guard.id}>
                  {guard.firstName} {guard.lastName}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="replacement-start">Inicio del reemplazo (opcional: ahora)</Label>
            <Input
              id="replacement-start"
              type="datetime-local"
              value={startsAt}
              onChange={(event) => {
                setStartsAt(event.target.value);
                setGuardId('');
              }}
              aria-invalid={invalidTime}
              aria-describedby={invalidTime ? 'replacement-start-error' : undefined}
            />
            {invalidTime && (
              <p id="replacement-start-error" role="alert" className="text-sm text-danger">
                Elegí una hora entre ahora y el fin del turno.
              </p>
            )}
          </div>
          {isPending && !invalidTime && <p role="status">Buscando vigiladores disponibles…</p>}
          {isError && (
            <Alert role="alert">
              No pudimos cargar los reemplazos.{' '}
              <Button type="button" variant="outline" onClick={() => void refetch()}>
                Reintentar
              </Button>
            </Alert>
          )}
          {data?.length === 0 && !invalidTime && (
            <p role="status">No hay vigiladores disponibles para ese horario.</p>
          )}
          {((warning && !warningReceived) || lateReceived) && (
            <Alert role="status">
              {warningReceived && 'Turno reasignado. '}
              El reemplazo podría no llegar al predio antes del fin del turno.
              {!warningReceived && ' Podés confirmar igual.'}
            </Alert>
          )}
          {midWindow && (
            <Alert role="status" className="border-warning bg-warning-soft text-warning">
              {warningReceived && !lateReceived && 'Turno reasignado. '}
              El reemplazo entra a mitad de la vuelta {midWindow.label} de {midWindow.roundName}: va
              a tener {midWindow.minutesLeft} minutos. Si no llega, podés validar la vuelta desde la
              revisión.
              {!warningReceived && ' Podés confirmar igual.'}
            </Alert>
          )}
          {error && <Alert role="alert">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                onOpenChange(false);
              }}
            >
              {warningReceived ? 'Cerrar' : 'Cancelar'}
            </Button>
            <Button
              type="submit"
              disabled={
                !guardId ||
                !data?.some((guard) => guard.id === guardId) ||
                invalidTime ||
                mutation.isPending ||
                warningReceived ||
                isPending ||
                isError
              }
            >
              {mutation.isPending ? 'Guardando…' : covering ? 'Cubrir el resto' : 'Reasignar'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
