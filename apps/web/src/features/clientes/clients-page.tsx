import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { ClientAccess, clientListItemSchema } from '@garita/shared';
import {
  clientAccessSchema,
  clientInputSchema,
  clientsPageSchema,
  clientResponseSchema,
  emptyRequestSchema,
  formatCuit,
} from '@garita/shared';
import { EllipsisVertical, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { DEFAULT_PAGE_SIZE, lastPage, type PageSize } from '@/lib/page-items';
import { apiGet, apiPost, apiPatch } from '@/lib/api-client';
import { useAuth } from '../auth/auth-context';
import { ClientUsersPanel } from './client-users-panel';
import { SitesMap } from '../mapa/sites-map';
import { errorMessage } from '@/lib/error-message';
import { useBusy } from '@/lib/use-busy';
import { z } from 'zod';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  DialogClose,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

import { DataTable, type DataSort } from '@/components/data-table';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useDebouncedSearch } from '@/lib/use-debounced-search';
import { cn } from '@/lib/utils';
import { EmptyState } from '@/components/empty-state';
import { StatusBadge } from '@/components/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableRow,
  TableCell,
} from '@/components/ui/table';

const response = z.looseObject({
  id: z.string(),
  invitationStatus: z.enum(['pending', 'sent', 'failed']).nullish(),
});
function invitationNotice(status?: 'pending' | 'sent' | 'failed' | null) {
  if (status === 'sent') return 'Cliente guardado. Enviamos la invitación a su correo.';
  if (status === 'failed')
    return 'Cliente guardado, pero no pudimos enviar la invitación. Reenviala desde la ficha.';
  return 'Cliente guardado.';
}
const SUMMARY = [
  { value: 'active', label: 'Activos' },
  { value: 'inactive', label: 'Inactivos' },
] as const;

const EMPTY_FORM = {
  name: '',
  firstName: '',
  lastName: '',
  position: '',
  email: '',
  phone: '',
  taxId: '',
};
type ClientForm = typeof EMPTY_FORM;
const FIELDS: { key: keyof ClientForm; label: string; optional?: true }[] = [
  { key: 'name', label: 'Empresa o razón social' },
  { key: 'taxId', label: 'CUIT (opcional)', optional: true },
  { key: 'firstName', label: 'Nombre' },
  { key: 'lastName', label: 'Apellido' },
  { key: 'position', label: 'Cargo (opcional)', optional: true },
  { key: 'phone', label: 'Teléfono' },
  { key: 'email', label: 'Correo' },
];

function ClientFields({
  idPrefix,
  form,
  onChange,
  emailHint,
}: {
  idPrefix: string;
  form: ClientForm;
  onChange: (form: ClientForm) => void;
  emailHint: string;
}) {
  return FIELDS.map(({ key, label, optional }) => {
    const id = `${idPrefix}-${key}`;
    return (
      <div key={key} className={cn('grid gap-2', key === 'email' && 'sm:col-span-2')}>
        <Label htmlFor={id}>{label}</Label>
        <Input
          id={id}
          required={!optional}
          type={key === 'email' ? 'email' : 'text'}
          aria-describedby={key === 'email' ? `${id}-hint` : undefined}
          value={form[key]}
          onChange={(event) => {
            onChange({ ...form, [key]: event.target.value });
          }}
        />
        {key === 'email' && (
          <p id={`${id}-hint`} className="text-sm text-muted-foreground">
            {emailHint}
          </p>
        )}
      </div>
    );
  });
}

const ACCESS_NOTICE: Record<ClientAccess, string> = {
  restored: 'Cliente reactivado. Su contacto ya puede volver a ingresar.',
  invited: 'Cliente reactivado. Enviamos una invitación nueva a su contacto.',
  failed:
    'Cliente reactivado, pero no pudimos restablecer el acceso de su contacto. Revisalo en la ficha.',
  none: 'Cliente reactivado. No tiene un contacto con acceso al portal.',
};

export function ClientsPage() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const { busy, run } = useBusy();
  const [form, setForm] = useState(EMPTY_FORM);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [status, setStatus] = useState('');
  // Arranca como lo ordena la API por defecto (nombre A–Z): el primer clic ya invierte.
  const [sort, setSort] = useState<DataSort>({ id: 'nombre', dir: 'asc' });
  // Busca solo cuando se deja de tipear, sin botón de buscar.
  const { input: searchInput, setInput: setSearchInput, search } = useDebouncedSearch(setPage);
  const params = new URLSearchParams({
    pagina: String(page),
    porPagina: String(pageSize),
  });
  if (status) params.set('estado', status);
  if (search) params.set('buscar', search);
  if (sort) {
    params.set('orden', sort.id);
    params.set('sentido', sort.dir);
  }
  const clients = useQuery({
    queryKey: ['clientes', 'listado', status, search, sort, page, pageSize],
    queryFn: () => apiGet(`/clientes?${params.toString()}`, clientsPageSchema),
    // Mantiene la tabla mientras llega la página nueva: buscar no parpadea.
    placeholderData: keepPreviousData,
  });
  // Se quitó lo último de la página (p. ej. una baja): volver a la última que tenga resultados.
  const total = clients.data?.total;
  if (total !== undefined && !clients.isPlaceholderData && page > lastPage(total, pageSize)) {
    setPage(lastPage(total, pageSize));
  }
  const changeStatus = (value: string) => {
    setStatus(value);
    setPage(1);
  };
  const create = useMutation({
    mutationFn: () => apiPost('/clientes', form, clientInputSchema, response),
    onSuccess: (client) => {
      void queryClient.invalidateQueries({ queryKey: ['clientes'] });
      setForm(EMPTY_FORM);
      setNotice(invitationNotice(client.invitationStatus));
      setCreating(false);
    },
  });
  const [error, setError] = useState('');
  const [editError, setEditError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [reactivating, setReactivating] = useState<{ id: string; name: string } | null>(null);
  const reactivate = useMutation({
    mutationFn: (id: string) =>
      apiPost(
        `/clientes/${id}/reactivar`,
        {},
        emptyRequestSchema,
        z.looseObject({ access: clientAccessSchema }),
      ),
    onSuccess: ({ access }) => {
      setReactivating(null);
      setNotice(ACCESS_NOTICE[access]);
      return queryClient.invalidateQueries({ queryKey: ['clientes'] });
    },
  });
  const [editing, setEditing] = useState<z.infer<typeof clientListItemSchema> | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_FORM);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const impact = useQuery({
    queryKey: ['cliente-impacto-baja', deleting?.id],
    enabled: deleting !== null,
    queryFn: () =>
      apiGet(
        `/clientes/${deleting?.id ?? ''}/impacto-baja`,
        z.looseObject({
          usersToDeactivate: z.number().optional(),
          shiftsToCancel: z.number(),
          weeklySchedulesToEnd: z.number(),
          inProgressShiftsToClose: z.number(),
          shifts: z.array(
            z.looseObject({ id: z.string(), startsAt: z.string(), endsAt: z.string() }),
          ),
        }),
      ),
  });
  return (
    <section aria-labelledby="clients-title" className="space-y-6">
      <Dialog open={creating} onOpenChange={setCreating}>
        <PageHeader
          id="clients-title"
          title="Clientes"
          description="Administrá los datos de contacto y los predios de tus clientes."
          actions={
            <DialogTrigger asChild>
              <Button>Nuevo cliente</Button>
            </DialogTrigger>
          }
        />
        <DialogContent className="space-y-4">
          <DialogTitle className="text-lg font-semibold">Nuevo cliente</DialogTitle>
          <DialogDescription>
            Al registrarlo enviamos la invitación al portal, válida durante 72 horas.
          </DialogDescription>
          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              const parsed = clientInputSchema.safeParse(form);
              if (!parsed.success) {
                setError(parsed.error.issues[0]?.message ?? 'Revisá los datos');
                return;
              }
              setError('');
              create.mutate();
            }}
          >
            <ClientFields
              idPrefix="client-create"
              form={form}
              onChange={setForm}
              emailHint="Le enviamos la invitación y lo usa para iniciar sesión."
            />
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancelar
                </Button>
              </DialogClose>
              <Button disabled={create.isPending}>Registrar y enviar invitación</Button>
            </div>
            {error && (
              <Alert variant="destructive" className="sm:col-span-2">
                {error}
              </Alert>
            )}
          </form>
          {create.error && <Alert variant="destructive">{errorMessage(create.error)}</Alert>}
        </DialogContent>
      </Dialog>
      {notice && <p role="status">{notice}</p>}
      {actionError && <Alert variant="destructive">{actionError}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-80">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Buscar clientes"
            placeholder="Buscar por nombre, contacto, correo o CUIT"
            className="pl-9"
            value={searchInput}
            onChange={(event) => {
              setSearchInput(event.target.value);
            }}
          />
        </div>
        <NativeSelect
          aria-label="Filtrar por estado"
          value={status}
          onChange={(event) => {
            changeStatus(event.target.value);
          }}
        >
          <NativeSelectOption value="">Todos los estados</NativeSelectOption>
          <NativeSelectOption value="active">Activo</NativeSelectOption>
          <NativeSelectOption value="inactive">Inactivo</NativeSelectOption>
        </NativeSelect>
        {clients.data && (
          <div role="group" aria-label="Resumen de clientes" className="flex flex-wrap gap-2">
            {SUMMARY.map(({ value, label }) => {
              const pressed = status === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => {
                    changeStatus(pressed ? '' : value);
                  }}
                  className={cn(
                    'flex min-h-9 items-baseline gap-2 rounded-md border-[1.5px] px-3 py-1.5 text-sm transition-colors',
                    pressed
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-input bg-card hover:bg-muted',
                  )}
                >
                  <span className="text-base font-semibold tabular-nums">
                    {clients.data.resumen[value]}
                  </span>
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </div>
      {clients.isPending ? (
        <div role="status" className="space-y-3">
          <span className="sr-only">Cargando clientes…</span>
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-12 w-full" />
          ))}
        </div>
      ) : clients.isError ? (
        <Alert variant="destructive">No se pudieron cargar los clientes.</Alert>
      ) : (
        <div className="space-y-4">
          {clients.data.items.length > 0 ? (
            <div className="overflow-x-auto border-[1.5px] border-input">
              <DataTable
                label="Clientes"
                sort={sort}
                onSortChange={(next) => {
                  setSort(next);
                  setPage(1);
                }}
                rows={clients.data.items}
                getRowId={(client) => client.id}
                columns={[
                  {
                    id: 'nombre',
                    value: (client) => client.name,
                    header: 'Cliente',
                    cell: (client) => (
                      <>
                        <Link
                          className="block truncate font-semibold hover:underline"
                          to={`/clientes/${client.id}`}
                        >
                          {client.name}
                        </Link>
                        <span className="block truncate text-sm text-muted-foreground tabular-nums">
                          {client.taxId ? `CUIT ${formatCuit(client.taxId)}` : 'Sin CUIT'}
                        </span>
                      </>
                    ),
                  },
                  {
                    id: 'contacto',
                    value: (client) => `${client.firstName} ${client.lastName}`,
                    header: 'Contacto',
                    cell: (client) => (
                      <>
                        <span className="block truncate">
                          {client.firstName} {client.lastName}
                        </span>
                        <span className="block truncate text-sm text-muted-foreground">
                          {client.email}
                        </span>
                      </>
                    ),
                  },
                  {
                    id: 'telefono',
                    value: (client) => client.phone,
                    header: 'Teléfono',
                    width: 176,
                    cell: (client) => (
                      <a
                        href={`tel:${client.phone.replace(/[^+\d]/g, '')}`}
                        className="tabular-nums hover:underline"
                      >
                        {client.phone}
                      </a>
                    ),
                  },
                  {
                    id: 'predios',
                    value: (client) => client._count.sites,
                    header: 'Predios',
                    width: 112,
                    align: 'right',
                    cell: (client) => (
                      <Link
                        to={`/clientes/${client.id}`}
                        className="tabular-nums hover:underline"
                        aria-label={`${String(client._count.sites)} predios de ${client.name}`}
                      >
                        {client._count.sites}
                      </Link>
                    ),
                  },
                  {
                    id: 'estado',
                    value: (client) => client.status,
                    header: 'Estado',
                    width: 128,
                    cell: (client) => (
                      <StatusBadge tone={client.status === 'active' ? 'success' : 'neutral'}>
                        {client.status === 'active' ? 'Activo' : 'Inactivo'}
                      </StatusBadge>
                    ),
                  },
                  {
                    id: 'actions',
                    header: 'Acciones',
                    hideHeader: true,
                    width: 64,
                    align: 'right',
                    cell: (client) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Más acciones de ${client.name}`}
                          >
                            <EllipsisVertical aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-auto">
                          <DropdownMenuItem asChild>
                            <Link to={`/clientes/${client.id}`}>Ver ficha</Link>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => {
                              setEditError('');
                              setEditing(client);
                              setEditForm({
                                name: client.name,
                                firstName: client.firstName,
                                lastName: client.lastName,
                                position: client.position ?? '',
                                phone: client.phone,
                                email: client.email,
                                taxId: client.taxId ? formatCuit(client.taxId) : '',
                              });
                            }}
                          >
                            Editar
                          </DropdownMenuItem>
                          {client.status === 'inactive' && (
                            <DropdownMenuItem
                              onSelect={() => {
                                reactivate.reset();
                                setReactivating({ id: client.id, name: client.name });
                              }}
                            >
                              Reactivar
                            </DropdownMenuItem>
                          )}
                          {client.status === 'active' && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => {
                                  setDeleting({ id: client.id, name: client.name });
                                }}
                              >
                                Dar de baja
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ),
                  },
                ]}
              />
            </div>
          ) : status || search ? (
            <EmptyState
              title="No hay clientes para mostrar"
              description="Revisá la búsqueda o los filtros."
            />
          ) : (
            <EmptyState
              title="Todavía no hay clientes"
              description="Registrá un cliente para empezar a organizar sus predios."
              action={
                <Button
                  variant="outline"
                  onClick={() => {
                    setCreating(true);
                  }}
                >
                  Nuevo cliente
                </Button>
              }
            />
          )}
          <Pagination
            page={page}
            pageSize={pageSize}
            total={clients.data.total}
            shown={clients.data.items.length}
            label="clientes"
            onPage={setPage}
            onPageSize={(size) => {
              setPageSize(size);
              setPage(1);
            }}
          />
        </div>
      )}
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
            setEditError('');
          }
        }}
      >
        <DialogContent aria-describedby="client-edit-description" className="space-y-4">
          <DialogTitle className="text-lg font-semibold">Editar cliente</DialogTitle>
          <DialogDescription id="client-edit-description">
            Actualizá todos los datos del cliente.
          </DialogDescription>
          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(event) => {
              event.preventDefault();
              const parsed = clientInputSchema.safeParse(editForm);
              if (!parsed.success) {
                setEditError(parsed.error.issues[0]?.message ?? 'Revisá los datos');
                return;
              }
              if (!editing) return;
              void run(() =>
                apiPatch(`/clientes/${editing.id}`, parsed.data, clientInputSchema, response)
                  .then((client) => {
                    setEditing(null);
                    setEditError('');
                    setNotice(invitationNotice(client.invitationStatus));
                    return queryClient.invalidateQueries({ queryKey: ['clientes'] });
                  })
                  .catch((caught: unknown) => {
                    setEditError(errorMessage(caught));
                  }),
              );
            }}
          >
            <ClientFields
              idPrefix="client-edit"
              form={editForm}
              onChange={setEditForm}
              emailHint="Si tiene acceso al portal, cambia también su inicio de sesión. Con la invitación pendiente, la reenviamos al correo nuevo."
            />
            {editError && (
              <Alert variant="destructive" className="sm:col-span-2">
                {editError}
              </Alert>
            )}
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditing(null);
                }}
              >
                Cancelar
              </Button>
              <Button disabled={busy}>Guardar cambios</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent className="max-h-dvh overflow-y-auto space-y-4">
          <AlertDialogTitle className="text-lg font-semibold">
            Dar de baja al cliente
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">
            La baja de {deleting?.name} también dará de baja sus predios y quitará todas las
            asignaciones de supervisores.
          </AlertDialogDescription>
          {impact.isPending ? (
            <p role="status">Consultando el impacto de la baja…</p>
          ) : impact.isError ? (
            <Alert variant="destructive">
              No se pudo consultar el impacto. Cerrá el diálogo e intentá nuevamente.
            </Alert>
          ) : (
            <div className="my-4 space-y-2" aria-live="polite">
              <p>
                Se cancelarán {impact.data.shiftsToCancel} turnos, terminarán{' '}
                {impact.data.weeklySchedulesToEnd} programaciones semanales y se cerrarán{' '}
                {impact.data.inProgressShiftsToClose} turnos en curso. Se desactivarán{' '}
                {impact.data.usersToDeactivate ?? 0} usuarios del portal.
              </p>
              {impact.data.shifts.length > 0 && (
                <ul aria-label="Turnos que se cancelarán">
                  {impact.data.shifts.map((shift) => (
                    <li key={shift.id}>
                      {new Date(shift.startsAt).toLocaleString('es-AR')}–
                      {new Date(shift.endsAt).toLocaleString('es-AR')}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline">Cancelar</Button>
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={!impact.isSuccess}
              asChild
              onClick={() => {
                if (deleting) {
                  setActionError('');
                  void apiPost(
                    `/clientes/${deleting.id}/baja`,
                    { confirm: true },
                    z.object({ confirm: z.boolean() }),
                    response,
                  )
                    .then(() => queryClient.invalidateQueries({ queryKey: ['clientes'] }))
                    .catch((caught: unknown) => {
                      setActionError(errorMessage(caught));
                    });
                }
              }}
            >
              <Button variant="destructive">Confirmar baja</Button>
            </AlertDialogAction>
          </div>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={reactivating !== null}
        onOpenChange={(open) => {
          if (!open && !reactivate.isPending) setReactivating(null);
        }}
      >
        <AlertDialogContent className="space-y-4">
          <AlertDialogTitle className="text-lg font-semibold">Reactivar cliente</AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">
            {reactivating?.name} vuelve a estar activo con todos sus predios, incluso los que ya
            estaban inactivos antes de la baja, y el acceso de su contacto. No se recuperan turnos,
            programaciones, supervisores asignados ni etiquetas NFC. Los demás usuarios del portal
            se reactivan desde la ficha.
          </AlertDialogDescription>
          {reactivate.error && (
            <Alert variant="destructive">{errorMessage(reactivate.error)}</Alert>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <AlertDialogCancel asChild>
              <Button variant="outline" disabled={reactivate.isPending}>
                Cancelar
              </Button>
            </AlertDialogCancel>
            <Button
              disabled={reactivate.isPending}
              onClick={() => {
                if (reactivating) reactivate.mutate(reactivating.id);
              }}
            >
              Reactivar
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function ClientDetailPage() {
  const { user } = useAuth();
  const { id } = useParams();
  const client = useQuery({
    queryKey: ['cliente', id],
    queryFn: () => apiGet(`/clientes/${id ?? ''}`, clientResponseSchema),
    enabled: Boolean(id),
  });
  if (client.isPending) return <p role="status">Cargando ficha…</p>;
  if (client.isError)
    return <Alert variant="destructive">No se pudo cargar la ficha del cliente.</Alert>;
  const activeSites = client.data.sites.filter((site) => site.status === 'active');
  return (
    <section aria-labelledby="client-title" className="space-y-6">
      <Button variant="link" asChild>
        <Link to="/clientes">Volver a Clientes</Link>
      </Button>
      <PageHeader
        id="client-title"
        title={client.data.name}
        actions={
          <StatusBadge tone={client.data.status === 'active' ? 'success' : 'neutral'}>
            {client.data.status === 'active' ? 'Activo' : 'Inactivo'}
          </StatusBadge>
        }
      />
      <Card>
        <CardHeader>
          <h2 className="text-lg font-semibold">Datos de contacto</h2>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Nombre y apellido</dt>
              <dd>
                {client.data.firstName} {client.data.lastName}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Cargo</dt>
              <dd>{client.data.position ?? '—'}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Teléfono</dt>
              <dd className="tabular-nums">{client.data.phone}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Correo</dt>
              <dd className="break-all">{client.data.email}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
      {user?.role === 'admin' && (
        <ClientUsersPanel clientId={client.data.id} active={client.data.status === 'active'} />
      )}
      <Card>
        <CardHeader>
          <h2 className="text-lg font-semibold">Predios activos</h2>
        </CardHeader>
        <CardContent className="space-y-4">
          {activeSites.length > 0 && <SitesMap sites={activeSites} />}
          {activeSites.length === 0 ? (
            <EmptyState
              title="Este cliente no tiene predios activos."
              description="Los predios activos del cliente aparecerán acá."
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Predio</TableHead>
                    <TableHead>Dirección</TableHead>
                    <TableHead>Coordenadas</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeSites.map((site) => (
                    <TableRow key={site.id}>
                      <TableCell>{site.name}</TableCell>
                      <TableCell>{site.address}</TableCell>
                      <TableCell className="tabular-nums">
                        {site.latitude}, {site.longitude}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
