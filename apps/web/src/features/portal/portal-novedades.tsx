import { useState } from 'react';
import {
  INCIDENT_TYPE_LABELS,
  type portalEmergenciesSchema,
  type portalIncidentsSchema,
} from '@garita/shared';
import type { z } from 'zod';
import type { UseQueryResult } from '@tanstack/react-query';
import { DataTable } from '@/components/data-table';
import { EmptyState } from '@/components/empty-state';
import { Pagination } from '@/components/pagination';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { durationText, fullDateTime } from '@/lib/format-date';
import type { PageSize } from '@/lib/page-items';
import { IncidentPhotos } from './incident-photos';
import { numbered } from './numbered';

type Incidents = z.infer<typeof portalIncidentsSchema>;
type Emergencies = z.infer<typeof portalEmergenciesSchema>;
type Incident = Incidents['items'][number];
export type NovedadesTab = 'incidentes' | 'emergencias';

/** Una lista paginada en el servidor: página, tamaño y cómo cambiarlos. */
export interface ServerPage {
  page: number;
  pageSize: PageSize;
  onPage: (page: number) => void;
  onPageSize: (size: PageSize) => void;
}

function Failed({ what, retry }: { what: string; retry: () => void }) {
  return (
    <Alert role="alert">
      No se pudieron cargar {what}.{' '}
      <Button variant="outline" onClick={retry}>
        Reintentar {what}
      </Button>
    </Alert>
  );
}

/** Incidentes y emergencias del período en pestañas: una lista a la vez, a todo el ancho. */
export function PortalNovedades({
  tab,
  onTab,
  incidents,
  emergencies,
  incidentPage,
  emergencyPage,
  timezone,
}: {
  tab: NovedadesTab;
  onTab: (tab: NovedadesTab) => void;
  incidents: UseQueryResult<Incidents>;
  emergencies: UseQueryResult<Emergencies>;
  incidentPage: ServerPage;
  emergencyPage: ServerPage;
  timezone: string;
}) {
  // Se guarda la fila tocada, pero se muestra la versión más reciente si la lista se actualizó.
  const [clicked, setClicked] = useState<Incident | null>(null);
  const opened = clicked && (incidents.data?.items.find((row) => row.id === clicked.id) ?? clicked);
  const dateTime = (value: string) => fullDateTime(value, timezone);
  const count = (data?: { total: number }) =>
    data ? ` (${data.total.toLocaleString('es-AR')})` : '';
  const median = emergencies.data?.summary.medianMs ?? null;
  return (
    <section id="novedades" aria-labelledby="novedades-title" className="scroll-mt-4 space-y-3">
      <h2 id="novedades-title" className="t-headline">
        Novedades del período
      </h2>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          onTab(value as NovedadesTab);
        }}
      >
        <TabsList>
          <TabsTrigger value="incidentes" className="text-base">
            Incidentes{count(incidents.data)}
          </TabsTrigger>
          <TabsTrigger value="emergencias" className="text-base">
            Emergencias{count(emergencies.data)}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="incidentes" className="space-y-3">
          {incidents.isPending && <p role="status">Cargando incidentes…</p>}
          {incidents.error && <Failed what="incidentes" retry={() => void incidents.refetch()} />}
          {incidents.data?.total === 0 && (
            <EmptyState
              title="Sin incidentes compartidos"
              description="No hay incidentes visibles en el período elegido."
            />
          )}
          {incidents.data && incidents.data.total > 0 && (
            <>
              <div className="overflow-x-auto border-[1.5px] border-input">
                <DataTable
                  label="Incidentes compartidos"
                  sortable={false}
                  rows={incidents.data.items}
                  getRowId={(row) => row.id}
                  rowClassName={() => 'relative hover:bg-muted'}
                  columns={[
                    {
                      id: 'when',
                      header: 'Fecha',
                      width: 184,
                      className: 'tabular-nums',
                      cell: (row) => dateTime(row.occurredAt),
                    },
                    {
                      id: 'type',
                      header: 'Tipo',
                      width: 220,
                      cell: (row) => (
                        <button
                          type="button"
                          onClick={() => {
                            setClicked(row);
                          }}
                          className="block max-w-full truncate text-left font-semibold underline-offset-4 after:absolute after:inset-0 hover:underline"
                        >
                          {INCIDENT_TYPE_LABELS[row.type]}
                        </button>
                      ),
                    },
                    { id: 'site', header: 'Predio', width: 280, cell: (row) => row.site.name },
                    {
                      id: 'note',
                      header: 'Nota para el cliente',
                      className: 'whitespace-normal py-2',
                      cell: (row) => (
                        <span className="line-clamp-2">
                          {row.clientNote ?? 'Sin nota para el cliente.'}
                        </span>
                      ),
                    },
                    {
                      id: 'photos',
                      header: 'Fotos',
                      width: 96,
                      align: 'right',
                      className: 'tabular-nums',
                      cell: (row) => (row.photoCount > 0 ? row.photoCount : '—'),
                    },
                  ]}
                />
              </div>
              <Pagination
                {...incidentPage}
                total={incidents.data.total}
                shown={incidents.data.items.length}
                label="incidentes"
              />
            </>
          )}
        </TabsContent>
        <TabsContent value="emergencias" className="space-y-3">
          {emergencies.isPending && <p role="status">Cargando emergencias…</p>}
          {emergencies.error && (
            <Failed what="emergencias" retry={() => void emergencies.refetch()} />
          )}
          {emergencies.data?.total === 0 && (
            <EmptyState
              title="Sin emergencias"
              description="No hay emergencias resueltas en el período elegido."
            />
          )}
          {emergencies.data && emergencies.data.total > 0 && (
            <>
              <div className="overflow-x-auto border-[1.5px] border-input">
                <DataTable
                  label="Emergencias"
                  sortable={false}
                  rows={numbered(emergencies.data.items)}
                  getRowId={(row) => row.id}
                  columns={[
                    {
                      id: 'when',
                      header: 'Fecha',
                      width: 184,
                      className: 'tabular-nums',
                      cell: (row) => dateTime(row.triggeredAt),
                    },
                    { id: 'site', header: 'Predio', cell: (row) => row.site.name },
                    {
                      id: 'response',
                      header: 'Respuesta de la empresa',
                      width: 240,
                      className: 'tabular-nums',
                      cell: (row) => durationText(row.responseTimeMs),
                    },
                    {
                      id: 'vsMedian',
                      header: 'Frente a la típica',
                      width: 220,
                      className: 'tabular-nums',
                      cell: (row) => {
                        if (median === null) return '—';
                        const diff = row.responseTimeMs - median;
                        if (Math.abs(diff) < 1000) return 'Igual';
                        return diff > 0 ? (
                          <span className="font-semibold text-danger">
                            {durationText(diff)} más lenta
                          </span>
                        ) : (
                          `${durationText(-diff)} más rápida`
                        );
                      },
                    },
                  ]}
                />
              </div>
              <Pagination
                {...emergencyPage}
                total={emergencies.data.total}
                shown={emergencies.data.items.length}
                label="emergencias"
              />
            </>
          )}
        </TabsContent>
      </Tabs>
      <Sheet
        open={opened !== null}
        onOpenChange={(open) => {
          if (!open) setClicked(null);
        }}
      >
        <SheetContent className="w-full gap-4 overflow-y-auto p-6 data-[side=right]:sm:max-w-2xl">
          {opened && (
            <>
              <SheetHeader className="p-0">
                <SheetTitle className="t-headline">{INCIDENT_TYPE_LABELS[opened.type]}</SheetTitle>
                <SheetDescription className="text-base">
                  {opened.site.name} · {dateTime(opened.occurredAt)}
                </SheetDescription>
              </SheetHeader>
              <p className="text-base whitespace-pre-wrap break-words">
                {opened.clientNote ?? 'Sin nota para el cliente.'}
              </p>
              <IncidentPhotos id={opened.id} count={opened.photoCount} />
            </>
          )}
        </SheetContent>
      </Sheet>
    </section>
  );
}
