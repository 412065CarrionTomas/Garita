import { useState } from 'react';
import { BellIcon, BellOffIcon, X } from 'lucide-react';
import { useLocation } from 'react-router';
import { FloatingNotice } from '@/components/floating-notice';
import { Button } from '@/components/ui/button';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useFloatingNotice } from '@/lib/use-floating-notice';
import { cn } from '@/lib/utils';
import { describeStatus, notificationStatus } from './notifications';
import { useActivateNotifications } from './use-activate-notifications';
import { useNotificationStatus } from './use-notification-status';

const NOTIFICATIONS_PATH = '/preferencias';
const BUTTON =
  'flex shrink-0 items-center gap-2 rounded-md border-[1.5px] border-bar-muted px-2.5 text-sm font-semibold text-bar-foreground outline-none hover:bg-bar-foreground/10 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-bar-foreground disabled:opacity-60';

/**
 * Campana de la barra: aparece solo mientras falte activar las notificaciones y se pueda hacer algo.
 * Sin ellas no llega un pánico fuera del panel, así que el pedido no se esconde dentro de un menú.
 * Si el navegador las bloquea, explica cómo permitirlas en este equipo.
 */
export function NotificationControl({ variant = 'bar' }: { variant?: 'bar' | 'sheet' }) {
  const status = useNotificationStatus();
  const { notice, notify, close } = useFloatingNotice();
  const { busy, activate } = useActivateNotifications(notify);
  const [open, setOpen] = useState(false);
  // Al cambiar de pantalla el globo no queda colgado.
  const { pathname } = useLocation();
  const [shownAt, setShownAt] = useState(pathname);
  if (shownAt !== pathname) {
    setShownAt(pathname);
    setOpen(false);
  }
  // Si el permiso deja de estar bloqueado (otra pestaña, el navegador), la ayuda no queda abierta.
  if (open && status !== 'blocked' && status !== 'needs-install') setOpen(false);
  const feedback = notice && (
    <FloatingNotice key={notice.id} text={notice.text} tone={notice.tone} onClose={close} />
  );
  // En su propia pantalla, la campana repetiría lo que ya se está leyendo.
  if (pathname === NOTIFICATIONS_PATH) return feedback ?? null;
  const shape = variant === 'sheet' ? 'h-11' : 'size-9 justify-center px-0';
  if (status === 'blocked' || status === 'needs-install') {
    const { summary, help } = describeStatus(status);
    return (
      <>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Notificaciones: ${summary.toLocaleLowerCase('es')}`}
              title={summary}
              className={cn(BUTTON, shape)}
            >
              <BellOffIcon className="size-4" aria-hidden="true" />
              {variant === 'sheet' && summary}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label="Cómo activar las notificaciones"
            className="pr-11"
          >
            <p className="font-semibold">{summary}</p>
            <p className="mt-1">{help}</p>
            <PopoverClose asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Cerrar"
                className="absolute top-2 right-2"
              >
                <X aria-hidden="true" />
              </Button>
            </PopoverClose>
          </PopoverContent>
        </Popover>
        {feedback}
      </>
    );
  }
  if (status !== 'prompt' && status !== 'unregistered') return feedback ?? null;
  const label = busy ? 'Activando…' : 'Activar notificaciones';
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={busy}
        className={cn(BUTTON, shape)}
        onClick={() => {
          // Solo si el permiso quedó rechazado, la ayuda se abre sobre la campana.
          void activate().then(() => {
            setOpen(notificationStatus() === 'blocked');
          });
        }}
      >
        <BellIcon className="size-4" aria-hidden="true" />
        {variant === 'sheet' && label}
      </button>
      {feedback}
    </>
  );
}
