import { fireEvent, render, screen, within } from '@testing-library/react';
import { adminSummaryCatalog } from '@garita/shared';
import { BlocksPanel, type BlockDescription } from './blocks-panel';
import { initialEditorState } from './editor-state';
import type { ViewLayoutEditor } from './use-view-layout-editor';

function editorStub(items: ViewLayoutEditor['items']): ViewLayoutEditor {
  return {
    catalog: adminSummaryCatalog,
    state: initialEditorState,
    dispatch: jest.fn(),
    items,
    loadFailed: false,
    editing: true,
    dirty: false,
    canUndo: false,
    start: jest.fn(),
    cancel: jest.fn(),
    save: jest.fn(),
    saving: false,
    saveFailed: false,
    conflict: false,
    resolving: false,
    resolveFailed: false,
    keepMine: jest.fn().mockResolvedValue(undefined),
    takeTheirs: jest.fn().mockResolvedValue(undefined),
  };
}

const describeBlock = (id: string): BlockDescription => ({
  title: id === 'sites' ? 'Predios' : 'Turnos de hoy',
  presentations: [
    { value: 'compact', label: 'Compacto' },
    { value: 'full', label: 'Completo' },
  ],
  settings: [
    {
      key: 'period',
      label: 'Período',
      options: [
        { value: 'day', label: 'Día' },
        { value: 'week', label: 'Semana' },
      ],
    },
  ],
});

function openPanel(items: ViewLayoutEditor['items']) {
  const editor = editorStub(items);
  render(<BlocksPanel editor={editor} describe={describeBlock} />);
  fireEvent.click(screen.getByRole('button', { name: /Bloques/ }));
  return editor;
}

describe('BlocksPanel', () => {
  it('avisa cuántos bloques están ocultos en el botón', () => {
    const items = adminSummaryCatalog.defaultLayout.items.map((item) => ({
      ...item,
      hidden: item.id === 'sites' || item.id === 'guards',
    }));
    render(<BlocksPanel editor={editorStub(items)} describe={describeBlock} />);
    expect(screen.getByRole('button', { name: /Bloques/ })).toHaveTextContent('2 ocultos');
  });

  it('en singular dice un oculto y sin ocultos no muestra el aviso', () => {
    const items = adminSummaryCatalog.defaultLayout.items.map((item) => ({
      ...item,
      hidden: item.id === 'sites',
    }));
    const { unmount } = render(<BlocksPanel editor={editorStub(items)} describe={describeBlock} />);
    expect(screen.getByRole('button', { name: /Bloques/ })).toHaveTextContent('1 oculto');
    unmount();
    render(<BlocksPanel editor={editorStub(undefined)} describe={describeBlock} />);
    expect(screen.getByRole('button', { name: 'Bloques' })).toBeInTheDocument();
  });

  it('muestra u oculta cada bloque y cambia su presentación y sus ajustes', () => {
    const editor = openPanel(adminSummaryCatalog.defaultLayout.items);
    const dialog = screen.getByRole('dialog', { name: 'Bloques del diseño' });

    const sites = within(dialog).getByRole('group', { name: 'Predios' });
    fireEvent.click(within(sites).getByRole('switch'));
    expect(editor.dispatch).toHaveBeenLastCalledWith({ type: 'hidden', id: 'sites', hidden: true });

    fireEvent.click(within(sites).getByRole('button', { name: 'Completo' }));
    expect(editor.dispatch).toHaveBeenLastCalledWith({
      type: 'presentation',
      id: 'sites',
      presentation: 'full',
    });

    fireEvent.click(within(sites).getByRole('button', { name: 'Semana' }));
    expect(editor.dispatch).toHaveBeenLastCalledWith({
      type: 'settings',
      id: 'sites',
      patch: { period: 'week' },
    });
  });

  it('un bloque oculto no muestra presentación ni ajustes y el switch lo vuelve a mostrar', () => {
    const items = adminSummaryCatalog.defaultLayout.items.map((item) =>
      item.id === 'sites' ? { ...item, hidden: true } : item,
    );
    const editor = openPanel(items);
    const sites = within(screen.getByRole('dialog')).getByRole('group', { name: 'Predios' });
    expect(within(sites).getByText('Oculto')).toBeInTheDocument();
    expect(within(sites).queryByRole('group', { name: /Presentación/ })).not.toBeInTheDocument();
    expect(within(sites).queryByRole('button', { name: 'Completo' })).not.toBeInTheDocument();
    fireEvent.click(within(sites).getByRole('switch'));
    expect(editor.dispatch).toHaveBeenLastCalledWith({
      type: 'hidden',
      id: 'sites',
      hidden: false,
    });
  });

  it('un bloque que no está en el borrador no aparece en el panel', () => {
    openPanel(adminSummaryCatalog.defaultLayout.items.filter((item) => item.id !== 'sites'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('group', { name: 'Predios' })).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('switch')).toHaveLength(
      adminSummaryCatalog.defaultLayout.items.length - 1,
    );
  });
});
