import { render, screen } from '@testing-library/react';
import { INCIDENT_CLASSIFICATION_LABELS, INCIDENT_SEVERITY_LABELS } from '@garita/shared';
import {
  ageText,
  ClassificationBadge,
  FollowUpBadge,
  RowsSkeleton,
  SeverityBadge,
  shortcutsBlocked,
} from './incident-ui';

describe('insignias de incidentes', () => {
  it.each(['pending', 'client_visible', 'internal'] as const)(
    'la clasificación %s muestra su rótulo',
    (status) => {
      render(<ClassificationBadge status={status} />);
      expect(screen.getByText(INCIDENT_CLASSIFICATION_LABELS[status])).toBeInTheDocument();
    },
  );

  it('sin gravedad muestra un guion y con gravedad, su rótulo', () => {
    const { unmount } = render(<SeverityBadge severity={null} />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
    render(<SeverityBadge severity="high" />);
    expect(screen.getByText(INCIDENT_SEVERITY_LABELS.high)).toBeInTheDocument();
  });

  it('el seguimiento sin datos muestra un guion; abierto y cerrado, su estado', () => {
    const { unmount } = render(<FollowUpBadge status="none" />);
    expect(screen.getByText('—')).toBeInTheDocument();
    unmount();
    const { unmount: closeAll } = render(<FollowUpBadge status="open" />);
    expect(screen.getByText('Abierto')).toBeInTheDocument();
    closeAll();
    render(<FollowUpBadge status="closed" />);
    expect(screen.getByText('Cerrado')).toBeInTheDocument();
  });
});

describe('ageText', () => {
  it('en minutos, horas y días', () => {
    expect(ageText(40 * 60_000)).toBe('hace 40 min');
    expect(ageText(0)).toBe('hace 0 min');
    expect(ageText(-5 * 60_000)).toBe('hace 0 min');
    expect(ageText(27 * 3_600_000)).toBe('hace 27 h');
    expect(ageText(3 * 86_400_000)).toBe('hace 3 d');
  });
});

describe('RowsSkeleton', () => {
  it('anuncia la carga con su rótulo y muestra seis filas por defecto', () => {
    const { container } = render(<RowsSkeleton label="Cargando incidentes" />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando incidentes');
    expect(container.querySelectorAll('.h-11')).toHaveLength(6);
  });

  it('acepta la cantidad de filas', () => {
    const { container } = render(<RowsSkeleton label="Cargando" rows={2} />);
    expect(container.querySelectorAll('.h-11')).toHaveLength(2);
  });
});

describe('shortcutsBlocked', () => {
  const keyEvent = (target: EventTarget) => {
    const event = new KeyboardEvent('keydown', { bubbles: true });
    target.dispatchEvent(event);
    return event;
  };

  it('no atiende atajos mientras se escribe en un campo', () => {
    const input = document.createElement('input');
    document.body.append(input);
    expect(shortcutsBlocked(keyEvent(input))).toBe(true);
    input.remove();
  });

  it('tampoco mientras se escribe en un área de texto, un selector o un texto editable', () => {
    const area = document.createElement('textarea');
    const select = document.createElement('select');
    const editable = document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    document.body.append(area, select, editable);
    expect(shortcutsBlocked(keyEvent(area))).toBe(true);
    expect(shortcutsBlocked(keyEvent(select))).toBe(true);
    expect(shortcutsBlocked(keyEvent(editable))).toBe(true);
    area.remove();
    select.remove();
    editable.remove();
  });

  it('con un diálogo abierto no atiende atajos, y sin nada abierto sí', () => {
    const plain = document.createElement('div');
    document.body.append(plain);
    expect(shortcutsBlocked(keyEvent(plain))).toBe(false);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(shortcutsBlocked(keyEvent(plain))).toBe(true);
    dialog.remove();
    plain.remove();
  });

  it('un evento que no sale de un elemento se evalúa solo por el diálogo', () => {
    expect(shortcutsBlocked(keyEvent(document))).toBe(false);
  });
});
