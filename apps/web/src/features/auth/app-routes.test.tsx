import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { AuthMeResponse } from '@garita/shared';

import { AppShell } from '@/components/app-shell';
import type { NavLinkItem, NavSection } from '@/components/app-shell';
import { useAuth } from './auth-context';
import { AppRoutes, PublicFaqRoute, RoleLayout } from './routes';
import { useRealtime } from '@/lib/realtime';
import { useAccountSuspension } from '../cuenta/suspendida/use-account-suspension';
import { useIncidentPendingCount } from '../incidentes/incidents-page';
import { useReviewCount } from '../revision/review-page';
import { useOpenNotices } from '../avisos/queries';
import { useActivePanicAlerts } from '../panico/queries';
import { homePathForRole } from './role-routes';

// Las rutas se prueban con las pantallas reemplazadas: el shim de react-router pinta todas las rutas
// de primer nivel a la vez y no ejecuta las anidadas, así que se verifica qué queda en pantalla.
// Navigate del shim no pinta nada: acá muestra a dónde redirige, para probar las redirecciones.
jest.mock('react-router', () => ({
  ...jest.requireActual<object>('react-router'),
  Navigate: ({ to }: { to: string }) => <p>Redirige a {to}</p>,
}));
jest.mock('./auth-context', () => ({ useAuth: jest.fn() }));
jest.mock('@/lib/realtime', () => ({ useRealtime: jest.fn() }));
jest.mock('@/components/app-shell', () => ({
  AppShell: jest.fn(({ children }: { children: ReactNode }) => (
    <div data-testid="shell">{children}</div>
  )),
}));
jest.mock('@/components/floating-notice', () => ({
  FloatingNotice: ({ text, onClose }: { text: string; onClose: () => void }) => (
    <button type="button" onClick={onClose}>
      {text}
    </button>
  ),
}));
jest.mock('../cuenta/grace-banner', () => ({ GraceBanner: () => null }));
jest.mock('../cuenta/trial-banner', () => ({ TrialBanner: () => null }));
jest.mock('../cuenta/suspendida/use-account-suspension', () => ({
  useAccountSuspension: jest.fn(),
}));
jest.mock('../cuenta/suspendida/account-suspended-gate', () => ({
  AccountSuspendedGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('../legal/legal-acceptance-gate', () => ({
  LegalAcceptanceGate: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('../panico/panic-banner', () => ({
  PanicBanner: ({ count }: { count: number }) => <p>Pánico activo: {count}</p>,
}));
jest.mock('../panico/queries', () => ({ useActivePanicAlerts: jest.fn() }));
jest.mock('../avisos/queries', () => ({ useOpenNotices: jest.fn() }));
jest.mock('../revision/review-page', () => ({
  ReviewPage: () => null,
  useReviewCount: jest.fn(),
}));
jest.mock('../incidentes/incidents-page', () => ({
  IncidentsPage: () => null,
  IncidentsQueueRedirect: () => null,
  IncidentDetailPage: () => null,
  useIncidentPendingCount: jest.fn(),
}));
jest.mock('./login-page', () => ({ LoginPage: () => <p>Pantalla de ingreso</p> }));
jest.mock('./recovery-page', () => ({ RecoveryPage: () => null }));
jest.mock('../activacion/activation-page', () => ({ ActivationPage: () => null }));
jest.mock('../legal/legal-pages', () => ({ PrivacyPage: () => null, TermsPage: () => null }));
jest.mock('../ayuda/faq-page', () => ({
  FaqPage: () => null,
  PublicFaqPage: () => <p>Ayuda pública</p>,
}));
jest.mock('../notificaciones/notification-preferences-page', () => ({
  NotificationPreferencesPage: () => null,
}));
jest.mock('../personal/personal-page', () => ({ PersonalPage: () => null }));
jest.mock('../clientes/clients-page', () => ({
  ClientsPage: () => null,
  ClientDetailPage: () => null,
}));
jest.mock('../predios/sites-page', () => ({ SitesPage: () => null }));
jest.mock('../turnos/shifts-page', () => ({ ShiftsPage: () => null }));
jest.mock('../turnos/programaciones/schedules-page', () => ({ SchedulesPage: () => null }));
jest.mock('../supervision/supervision-page', () => ({ SupervisionPage: () => null }));
jest.mock('../supervision/shift-detail-page', () => ({ ShiftDetailPage: () => null }));
jest.mock('../avisos/notices-page', () => ({ NoticesPage: () => null }));
jest.mock('../avisos/notice-detail-page', () => ({ NoticeDetailPage: () => null }));
jest.mock('../panico/panic-list-page', () => ({ PanicListPage: () => null }));
jest.mock('../panico/panic-detail-page', () => ({ PanicDetailPage: () => null }));
jest.mock('../panico/sms-inbound-page', () => ({ SmsInboundPage: () => null }));
jest.mock('../reportes/reports-page', () => ({ ReportsPage: () => null }));
jest.mock('../reportes/incidentes/incident-reports-page', () => ({
  IncidentReportsPage: () => null,
}));
jest.mock('../portal/portal-page', () => ({ PortalPage: () => null }));
jest.mock('../suscripcion/subscription-page', () => ({ SubscriptionPage: () => null }));
jest.mock('../resumen/summary-page', () => ({ SummaryPage: () => null }));

const useAuthMock = jest.mocked(useAuth);
const shellMock = jest.mocked(AppShell);
const realtimeMock = jest.mocked(useRealtime);
const suspensionMock = jest.mocked(useAccountSuspension);
const pendingMock = jest.mocked(useIncidentPendingCount);
const reviewsMock = jest.mocked(useReviewCount);
const noticesMock = jest.mocked(useOpenNotices);
const panicMock = jest.mocked(useActivePanicAlerts);

// Los hooks de datos devuelven respuestas de query: solo importa `data`.
function answer<F extends (...args: never[]) => unknown>(
  hook: jest.MockedFunction<F>,
  data: object | undefined,
) {
  hook.mockReturnValue({ data } as ReturnType<F>);
}

const profile = (role: AuthMeResponse['role']): AuthMeResponse => ({
  id: 'u1',
  firstName: 'Ana',
  lastName: 'García',
  email: 'ana@example.com',
  role,
  status: 'active',
  company: { id: 'c1', name: 'Seguridad Norte' },
  allowedChannels: ['web'],
});

function sessionAs(role: AuthMeResponse['role'] | null, loading = false) {
  useAuthMock.mockReturnValue({
    user: role ? profile(role) : null,
    loading,
    error: '',
    login: jest.fn(),
    logout: jest.fn(),
    recover: jest.fn(),
    acceptLegal: jest.fn(),
    clearError: jest.fn(),
  });
}

function lastShellProps() {
  const call = shellMock.mock.lastCall;
  if (!call) throw new Error('AppShell no se renderizó');
  return call[0];
}

function childrenOf(section: NavSection): NavLinkItem[] {
  return 'children' in section ? section.children : [];
}

function titles(sections: NavSection[]): string[] {
  return sections.flatMap((section) => [section.title, ...titles(childrenOf(section))]);
}

function findSection(title: string): NavSection {
  const section = lastShellProps().sections.find((item) => item.title === title);
  if (!section) throw new Error(`Falta la sección ${title}`);
  return section;
}

beforeEach(() => {
  jest.clearAllMocks();
  suspensionMock.mockReturnValue(false);
  answer(pendingMock, { count: 5 });
  answer(reviewsMock, { count: 4 });
  answer(noticesMock, { unseenOpenCount: 2 });
  answer(panicMock, { activeCount: 3, items: [] });
  realtimeMock.mockReturnValue({
    connected: true,
    incident: null,
    announcement: '',
    dismissIncident: jest.fn(),
  });
});

describe('AppRoutes', () => {
  it('sin sesión ofrece ingreso y la ayuda pública, sin mostrar el panel', () => {
    sessionAs(null);
    render(<AppRoutes />);
    expect(screen.getByText('Pantalla de ingreso')).toBeInTheDocument();
    expect(screen.getByText('Ayuda pública')).toBeInTheDocument();
    expect(screen.queryByTestId('shell')).not.toBeInTheDocument();
  });

  it('con sesión no repite la ayuda pública y arma el panel del rol', () => {
    sessionAs('admin');
    render(<AppRoutes />);
    expect(screen.queryByText('Ayuda pública')).not.toBeInTheDocument();
    expect(screen.getByTestId('shell')).toBeInTheDocument();
    expect(lastShellProps().homePath).toBe('/resumen');
  });

  it('mientras verifica la sesión muestra el aviso y no el panel', () => {
    sessionAs(null, true);
    render(<AppRoutes />);
    const statuses = screen.getAllByRole('status');
    expect(statuses.length).toBeGreaterThan(0);
    for (const status of statuses) {
      expect(status).toHaveTextContent('Verificando sesión…');
    }
    expect(screen.queryByTestId('shell')).not.toBeInTheDocument();
    expect(screen.queryByText('Ayuda pública')).not.toBeInTheDocument();
  });

  it('un rol que no entra al panel vuelve a su inicio y el panel no se muestra', () => {
    sessionAs('guard');
    render(<AppRoutes />);
    expect(screen.queryByTestId('shell')).not.toBeInTheDocument();
    expect(screen.getAllByText(`Redirige a ${homePathForRole('guard')}`).length).toBeGreaterThan(0);
  });
});

describe('PublicFaqRoute', () => {
  it('espera a verificar la sesión antes de mostrar la ayuda pública', () => {
    sessionAs(null, true);
    render(<PublicFaqRoute />);
    expect(screen.getByRole('status')).toHaveTextContent('Verificando sesión…');
    expect(screen.queryByText('Ayuda pública')).not.toBeInTheDocument();
  });

  it('muestra la ayuda pública cuando ya se verificó la sesión', () => {
    sessionAs(null);
    render(<PublicFaqRoute />);
    expect(screen.getByText('Ayuda pública')).toBeInTheDocument();
  });
});

describe('RoleLayout', () => {
  it('no pinta nada sin usuario', () => {
    sessionAs(null);
    const { container } = render(<RoleLayout />);
    expect(container).toBeEmptyDOMElement();
    expect(shellMock).not.toHaveBeenCalled();
  });

  it('admin ve Resumen, Gestión completa y los pendientes con sus cuentas', () => {
    sessionAs('admin');
    render(<RoleLayout />);
    expect(titles(lastShellProps().sections)).toEqual(
      expect.arrayContaining(['Resumen', 'Clientes', 'SMS recibidos', 'Predios']),
    );
    expect(childrenOf(findSection('Pendientes'))).toEqual([
      expect.objectContaining({ path: '/alertas-panico', count: 3, tone: 'danger' }),
      expect.objectContaining({ path: '/avisos', count: 2 }),
      expect.objectContaining({ path: '/revision', count: 4, tone: 'danger' }),
    ]);
    expect(childrenOf(findSection('Incidentes'))[0]).toMatchObject({ count: 5, tone: 'warning' });
    expect(lastShellProps().notificationsPath).toBe('/preferencias');
    expect(lastShellProps().alert).toEqual({ path: '/alertas-panico', title: 'Pánico', count: 3 });
    expect(lastShellProps().accountLinks).toEqual([
      { path: '/suscripcion', title: 'Suscripción y cobros' },
      { path: '/ayuda', title: 'Preguntas frecuentes' },
    ]);
  });

  it('supervisor no ve Resumen, Clientes ni SMS, pero sí los pendientes', () => {
    sessionAs('supervisor');
    render(<RoleLayout />);
    const all = titles(lastShellProps().sections);
    expect(all).not.toContain('Resumen');
    expect(all).not.toContain('Clientes');
    expect(all).not.toContain('SMS recibidos');
    expect(all).toContain('Pendientes');
    expect(lastShellProps().accountLinks).toEqual([
      { path: '/ayuda', title: 'Preguntas frecuentes' },
    ]);
  });

  it('con la cuenta suspendida deja solo lo esencial y no consulta los pendientes', () => {
    suspensionMock.mockReturnValue(true);
    sessionAs('admin');
    render(<RoleLayout />);
    expect(lastShellProps().sections).toEqual([
      { path: '/supervision', title: 'Turnos en curso' },
      { path: '/avisos', title: 'Avisos' },
      { path: '/alertas-panico', title: 'Alertas de pánico' },
    ]);
    expect(pendingMock).toHaveBeenLastCalledWith(false);
    expect(reviewsMock).toHaveBeenLastCalledWith(false);
    expect(noticesMock).toHaveBeenLastCalledWith(true);
  });

  it('el cliente solo ve Reportes y no tiene avisos de personal', () => {
    sessionAs('client');
    render(<RoleLayout />);
    expect(lastShellProps().sections).toEqual([{ path: '/reportes', title: 'Reportes' }]);
    expect(lastShellProps().notificationsPath).toBeUndefined();
    expect(lastShellProps().alert).toBeUndefined();
    expect(screen.queryByText(/Pánico activo/)).not.toBeInTheDocument();
    expect(lastShellProps().accountLinks).toEqual([
      { path: '/ayuda', title: 'Preguntas frecuentes' },
    ]);
  });

  it('sin datos de pendientes muestra cero en cada contador', () => {
    answer(pendingMock, undefined);
    answer(reviewsMock, undefined);
    answer(noticesMock, undefined);
    answer(panicMock, undefined);
    sessionAs('admin');
    render(<RoleLayout />);
    expect(childrenOf(findSection('Pendientes')).map((child) => child.count)).toEqual([0, 0, 0]);
    expect(childrenOf(findSection('Incidentes'))[0]).toMatchObject({ count: 0 });
    expect(lastShellProps().alert).toEqual({ path: '/alertas-panico', title: 'Pánico', count: 0 });
  });

  it('avisa que se reconecta cuando el tiempo real del personal se corta', () => {
    realtimeMock.mockReturnValue({
      connected: false,
      incident: null,
      announcement: '',
      dismissIncident: jest.fn(),
    });
    sessionAs('supervisor');
    render(<RoleLayout />);
    expect(lastShellProps().notice).toBe('Reconectando…');
  });

  it('no avisa reconexión a un cliente aunque el tiempo real esté cortado', () => {
    realtimeMock.mockReturnValue({
      connected: false,
      incident: null,
      announcement: '',
      dismissIncident: jest.fn(),
    });
    sessionAs('client');
    render(<RoleLayout />);
    expect(lastShellProps().notice).toBeUndefined();
  });

  it('muestra el anuncio para lectores de pantalla y el banner de pánico solo al personal', () => {
    realtimeMock.mockReturnValue({
      connected: true,
      incident: null,
      announcement: 'Nueva alerta en Planta Norte',
      dismissIncident: jest.fn(),
    });
    sessionAs('admin');
    render(<RoleLayout />);
    expect(screen.getByText('Nueva alerta en Planta Norte')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Pánico activo: 3')).toBeInTheDocument();
  });

  it('muestra el aviso de incidente y lo cierra al pedirlo', () => {
    const dismissIncident = jest.fn();
    realtimeMock.mockReturnValue({
      connected: true,
      incident: { id: 7, text: 'Incidente en Depósito Sur' },
      announcement: '',
      dismissIncident,
    });
    sessionAs('supervisor');
    render(<RoleLayout />);
    fireEvent.click(screen.getByRole('button', { name: 'Incidente en Depósito Sur' }));
    expect(dismissIncident).toHaveBeenCalledTimes(1);
  });

  it('cerrar sesión desde la barra llama a logout', () => {
    const logout = jest.fn().mockResolvedValue(undefined);
    useAuthMock.mockReturnValue({
      user: profile('admin'),
      loading: false,
      error: '',
      login: jest.fn(),
      logout,
      recover: jest.fn(),
      acceptLegal: jest.fn(),
      clearError: jest.fn(),
    });
    render(<RoleLayout />);
    lastShellProps().onLogout();
    expect(logout).toHaveBeenCalledTimes(1);
  });
});
