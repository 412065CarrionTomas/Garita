import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  deviceSchema,
  notificationPreferencesSchema,
  type Device,
  type NotificationKind,
  type NotificationPreferences,
} from '@garita/shared';
import { z } from 'zod';
import { DataTable } from '@/components/data-table';
import { FloatingNotice } from '@/components/floating-notice';
import { PageHeader } from '@/components/page-header';
import { StatusBadge } from '@/components/status-badge';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { apiDelete, apiGet, apiPut } from '@/lib/api-client';
import { fullDateTime } from '@/lib/format-date';
import { useFloatingNotice, type NoticeTone } from '@/lib/use-floating-notice';
import { Panel } from '@/components/panel';
import {
  currentDeviceId,
  describeStatus,
  forgetCurrentDevice,
  releasePushSubscription,
} from './notifications';
import { useActivateNotifications } from './use-activate-notifications';
import { useNotificationStatus } from './use-notification-status';

const devicesSchema = z.array(deviceSchema);
type Notify = (text: string, tone?: NoticeTone) => void;

interface KindRow {
  kind: NotificationKind;
  name: string;
  when: string;
  why: string;
}
/** Lo que le llega a supervisores y administradores, lo más urgente primero. */
const KINDS: KindRow[] = [
  {
    kind: 'panic',
    name: 'Alerta de pánico',
    when: 'Un vigilador pide ayuda.',
    why: 'Es una emergencia.',
  },
  {
    kind: 'shift_without_guard',
    name: 'Turno sin vigilador',
    when: 'Un turno está por empezar y nadie lo tiene asignado.',
    why: 'El predio queda sin vigilancia.',
  },
  {
    kind: 'shift_closed_early',
    name: 'Turno cerrado antes de hora',
    when: 'Un vigilador cierra su turno y falta cubrir el resto.',
    why: 'El predio queda sin vigilancia.',
  },
  {
    kind: 'shift_not_started',
    name: 'Turno no iniciado',
    when: 'Pasaron 15 minutos de la hora y el turno no empezó.',
    why: 'La podés silenciar: se sigue viendo en Avisos.',
  },
  {
    kind: 'round_missed',
    name: 'Ronda incumplida',
    when: 'Una ronda terminó y le faltan puntos.',
    why: 'Hay que decidir qué hacer en el momento.',
  },
  {
    kind: 'round_in_review',
    name: 'Ronda en revisión',
    when: 'Una ronda tiene marcas graves.',
    why: 'No cuenta hasta que alguien la decida.',
  },
  {
    kind: 'incident_new',
    name: 'Incidente nuevo',
    when: 'Un vigilador reporta un incidente.',
    why: 'Hay que clasificarlo.',
  },
  {
    kind: 'shift_unsynced',
    name: 'Turno sin sincronizar',
    when: 'Un turno terminó y faltan sus datos.',
    why: 'Pueden perderse registros.',
  },
];
const PLATFORMS: Record<Device['platform'], string> = {
  android: 'Android',
  ios: 'iPhone o iPad',
  web: 'Computadora',
};
const deviceName = (device: Device) => device.label ?? PLATFORMS[device.platform];

function DeviceSection({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const status = useNotificationStatus();
  const { busy, activate } = useActivateNotifications(notify);
  const { summary, help } = describeStatus(status);
  const canActivate = status === 'prompt' || status === 'unregistered';
  return (
    <Panel title="Este dispositivo">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
        <StatusBadge
          tone={
            status === 'active'
              ? 'success'
              : status === 'blocked' || canActivate
                ? 'warning'
                : 'neutral'
          }
        >
          {summary}
        </StatusBadge>
        <p className="min-w-0 flex-1 basis-80 text-base">
          {status !== 'active' && (
            <strong className="block font-semibold">
              Acá no te llega ninguna, ni siquiera las obligatorias.
            </strong>
          )}
          {help}
        </p>
        {canActivate && (
          <Button
            disabled={busy}
            onClick={() => {
              void activate().then((active) => {
                if (active) void client.invalidateQueries({ queryKey: ['dispositivos'] });
              });
            }}
          >
            {busy ? 'Activando…' : 'Activar notificaciones'}
          </Button>
        )}
      </div>
    </Panel>
  );
}

function KindsSection({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  const preferences = useQuery({
    queryKey: ['notification-preferences'],
    queryFn: () => apiGet('/mis-preferencias/notificaciones', notificationPreferencesSchema),
  });
  const save = useMutation({
    mutationFn: (input: NotificationPreferences) =>
      apiPut(
        '/mis-preferencias/notificaciones',
        input,
        notificationPreferencesSchema,
        notificationPreferencesSchema,
      ),
    onSuccess: (data) => {
      client.setQueryData(['notification-preferences'], data);
      notify(
        data.shift_not_started
          ? 'Te vamos a notificar los turnos no iniciados.'
          : 'Silenciaste los turnos no iniciados.',
      );
    },
    onError: () => {
      notify('No pudimos guardar la preferencia. Volvé a intentar.', 'danger');
    },
  });
  return (
    <Panel title="Qué te notificamos">
      {preferences.isPending ? (
        <div role="status" className="p-4">
          <span className="sr-only">Cargando preferencias…</span>
          <Skeleton className="h-24 w-full" />
        </div>
      ) : preferences.isError ? (
        <Alert variant="destructive" className="m-4 w-auto">
          No pudimos cargar tus preferencias.{' '}
          <Button variant="outline" size="sm" onClick={() => void preferences.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : (
        <DataTable
          label="Qué te notificamos"
          sortable={false}
          rows={KINDS}
          getRowId={(row) => row.kind}
          columns={[
            {
              id: 'name',
              header: 'Notificación',
              width: 260,
              className: 'font-semibold',
              cell: (row) => row.name,
            },
            { id: 'when', header: 'Cuándo llega', cell: (row) => row.when },
            {
              id: 'why',
              header: 'Por qué',
              className: 'text-muted-foreground',
              cell: (row) => row.why,
            },
            {
              id: 'state',
              header: 'Estado',
              width: 176,
              cell: (row) =>
                row.kind === 'shift_not_started' ? (
                  <span className="flex items-center gap-2.5">
                    <Switch
                      aria-label="Notificarme los turnos no iniciados"
                      checked={preferences.data.shift_not_started}
                      disabled={save.isPending}
                      onCheckedChange={(checked) => {
                        save.mutate({ shift_not_started: checked });
                      }}
                    />
                    <span aria-hidden="true">
                      {preferences.data.shift_not_started ? 'Activada' : 'Silenciada'}
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">Obligatoria</span>
                ),
            },
          ]}
        />
      )}
    </Panel>
  );
}

function DevicesSection({ notify }: { notify: Notify }) {
  const client = useQueryClient();
  // Al activar o quitar cambia este equipo: se vuelve a renderizar sin pedir la lista de nuevo.
  useNotificationStatus();
  const current = currentDeviceId();
  const devices = useQuery({
    queryKey: ['dispositivos'],
    staleTime: 0,
    queryFn: async () => {
      const before = currentDeviceId();
      const list = await apiGet('/dispositivos', devicesSchema);
      // Se quitó desde otro equipo: este navegador ya no recibe nada, aunque creía que sí.
      // Si en el medio se activó otro equipo, ese registro no se toca.
      if (before && currentDeviceId() === before && !list.some((d) => d.id === before))
        forgetCurrentDevice();
      return list;
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      apiDelete(`/dispositivos/${encodeURIComponent(id)}`, z.object({ ok: z.literal(true) })),
    onSuccess: async (_result, id) => {
      notify('Dispositivo quitado: ya no le llegan notificaciones.');
      if (id !== currentDeviceId()) return;
      // Antes de olvidarlo: si se reactivara en el medio, se borraría el token nuevo.
      await releasePushSubscription();
      forgetCurrentDevice();
    },
    onError: () => {
      notify('No pudimos quitar el dispositivo. Volvé a intentar.', 'danger');
    },
    // También si falló con 404: la lista se actualiza igual.
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['dispositivos'] });
    },
  });
  return (
    <Panel title="Tus dispositivos">
      {devices.isPending ? (
        <div role="status" className="p-4">
          <span className="sr-only">Cargando dispositivos…</span>
          <Skeleton className="h-16 w-full" />
        </div>
      ) : devices.isError ? (
        <Alert variant="destructive" className="m-4 w-auto">
          No pudimos cargar tus dispositivos.{' '}
          <Button variant="outline" size="sm" onClick={() => void devices.refetch()}>
            Reintentar
          </Button>
        </Alert>
      ) : devices.data.length === 0 ? (
        <p className="p-4 text-base">
          Todavía no activaste las notificaciones en ningún dispositivo.
        </p>
      ) : (
        <DataTable
          label="Tus dispositivos"
          paginated="dispositivos"
          rows={devices.data}
          getRowId={(device) => device.id}
          columns={[
            {
              id: 'label',
              header: 'Dispositivo',
              className: 'font-semibold',
              value: deviceName,
              cell: (device) => (
                <>
                  {deviceName(device)}
                  {device.id === current && (
                    <span className="t-label ml-2 text-info">Este dispositivo</span>
                  )}
                </>
              ),
            },
            {
              id: 'created',
              header: 'Activado',
              type: 'date',
              width: 176,
              value: (device) => device.createdAt,
              className: 'tabular-nums',
              cell: (device) => fullDateTime(device.createdAt),
            },
            {
              id: 'seen',
              header: 'Última conexión',
              type: 'date',
              width: 176,
              value: (device) => device.lastSeenAt,
              className: 'tabular-nums',
              cell: (device) => fullDateTime(device.lastSeenAt),
            },
            {
              id: 'actions',
              header: 'Acciones',
              hideHeader: true,
              width: 112,
              align: 'right',
              cell: (device) => (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={remove.isPending}
                  aria-label={`Quitar ${deviceName(device)}, activado el ${fullDateTime(device.createdAt)}`}
                  onClick={() => {
                    remove.mutate(device.id);
                  }}
                >
                  Quitar
                </Button>
              ),
            },
          ]}
        />
      )}
    </Panel>
  );
}

/** Notificaciones push del usuario: si le llegan acá, cuáles y en qué otros equipos. */
export function NotificationPreferencesPage() {
  const { notice, notify, close } = useFloatingNotice();
  return (
    <section aria-labelledby="preferences-title" className="space-y-4">
      <PageHeader
        id="preferences-title"
        title="Notificaciones"
        description="Lo que te llega aunque el panel esté cerrado. Los avisos siempre se ven en el panel."
      />
      {notice && (
        <FloatingNotice key={notice.id} text={notice.text} tone={notice.tone} onClose={close} />
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <DeviceSection notify={notify} />
        <DevicesSection notify={notify} />
      </div>
      <KindsSection notify={notify} />
    </section>
  );
}
