import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { adminSummaryCatalog } from '@garita/shared';
import { EditToolbar } from './edit-toolbar';
import { initialEditorState } from './editor-state';
import type { ViewLayoutEditor } from './use-view-layout-editor';

function editorStub(overrides: Partial<ViewLayoutEditor> = {}): ViewLayoutEditor {
  return {
    catalog: adminSummaryCatalog,
    state: initialEditorState,
    dispatch: jest.fn(),
    items: adminSummaryCatalog.defaultLayout.items,
    loadFailed: false,
    editing: false,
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
    ...overrides,
  };
}

describe('EditToolbar fuera de edición', () => {
  it('ofrece editar el diseño cuando la pantalla es lo bastante ancha', () => {
    const editor = editorStub();
    render(<EditToolbar editor={editor} editable />);
    fireEvent.click(screen.getByRole('button', { name: 'Editar diseño' }));
    expect(editor.start).toHaveBeenCalledTimes(1);
  });

  it('no aparece en pantallas angostas ni sin diseño cargado', () => {
    const { container, rerender } = render(<EditToolbar editor={editorStub()} editable={false} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<EditToolbar editor={editorStub({ items: undefined })} editable />);
    expect(container).toBeEmptyDOMElement();
  });

  it('si el diseño no se pudo leer, no deja empezar a editar', () => {
    render(<EditToolbar editor={editorStub({ loadFailed: true })} editable />);
    expect(screen.getByRole('button', { name: 'Editar diseño' })).toBeDisabled();
  });
});

describe('EditToolbar en edición', () => {
  it('sin cambios, deshacer y guardar están apagados, y restablecer y cancelar siguen activos', () => {
    const editor = editorStub({ editing: true });
    render(
      <EditToolbar editor={editor} editable>
        <button type="button">Bloques</button>
      </EditToolbar>,
    );
    const bar = screen.getByRole('toolbar', { name: 'Edición del diseño' });
    expect(within(bar).getByRole('button', { name: 'Bloques' })).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(within(bar).getByRole('button', { name: 'Guardar diseño' })).toBeDisabled();
    fireEvent.click(within(bar).getByRole('button', { name: 'Restablecer diseño' }));
    expect(editor.dispatch).toHaveBeenCalledWith({ type: 'reset' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Cancelar' }));
    expect(editor.cancel).toHaveBeenCalledTimes(1);
  });

  it('con cambios, deshacer funciona y guardar envía el borrador', () => {
    const editor = editorStub({ editing: true, dirty: true, canUndo: true });
    render(<EditToolbar editor={editor} editable />);
    fireEvent.click(screen.getByRole('button', { name: 'Deshacer' }));
    expect(editor.dispatch).toHaveBeenCalledWith({ type: 'undo' });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar diseño' }));
    expect(editor.save).toHaveBeenCalledTimes(1);
  });

  it('con cambios, cancelar pide confirmación y descartar sale de la edición', async () => {
    const editor = editorStub({ editing: true, dirty: true });
    render(<EditToolbar editor={editor} editable />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByText('¿Descartar los cambios?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Seguir editando' }));
    await waitFor(() => {
      expect(screen.queryByText('¿Descartar los cambios?')).not.toBeInTheDocument();
    });
    expect(editor.cancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Descartar cambios' }));
    expect(editor.cancel).toHaveBeenCalledTimes(1);
  });

  it('mientras guarda, todo queda bloqueado y el botón dice que guarda', () => {
    render(
      <EditToolbar editor={editorStub({ editing: true, dirty: true, saving: true })} editable />,
    );
    expect(screen.getByRole('button', { name: 'Guardando…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restablecer diseño' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  });

  it('mientras trae cambios de otra pestaña, todo queda bloqueado sin decir que guarda', () => {
    render(
      <EditToolbar editor={editorStub({ editing: true, dirty: true, resolving: true })} editable />,
    );
    expect(screen.getByRole('button', { name: 'Guardar diseño' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deshacer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restablecer diseño' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  });

  it('Ctrl+Z deshace, salvo con Shift o Alt, dentro de un campo de texto o mientras guarda', () => {
    const editor = editorStub({ editing: true, dirty: true, canUndo: true });
    const { unmount } = render(
      <>
        <input aria-label="Texto" />
        <EditToolbar editor={editor} editable />
      </>,
    );
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(editor.dispatch).toHaveBeenLastCalledWith({ type: 'undo' });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, altKey: true });
    fireEvent.keyDown(document.body, { key: 'x', ctrlKey: true });
    fireEvent.keyDown(screen.getByLabelText('Texto'), { key: 'z', ctrlKey: true });
    expect(editor.dispatch).toHaveBeenCalledTimes(1);
    unmount();
  });

  it('Cmd+Z también deshace', () => {
    const editor = editorStub({ editing: true, canUndo: true });
    render(<EditToolbar editor={editor} editable />);
    fireEvent.keyDown(document.body, { key: 'Z', metaKey: true });
    expect(editor.dispatch).toHaveBeenCalledWith({ type: 'undo' });
  });

  it('mientras hay un guardado en curso, Ctrl+Z no toca el borrador', () => {
    const editor = editorStub({ editing: true, canUndo: true, saving: true });
    render(<EditToolbar editor={editor} editable />);
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(editor.dispatch).not.toHaveBeenCalled();
  });
});
