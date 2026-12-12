// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudioFiles } from './StudioFiles.js';
import { openInBuild } from './handoff.js';

afterEach(cleanup);

function setup() {
  const handlers = { onOpen: vi.fn(), onClose: vi.fn(), onRename: vi.fn(), onDelete: vi.fn() };
  render(
    <StudioFiles
      {...handlers}
      builds={[]}
      maps={[]}
      localBuilds={[{ id: 'b', name: 'Birch' }, { id: 'a', name: 'Ash' }]}
      loading={false}
    />,
  );
  return { ...handlers, search: screen.getByRole('searchbox') };
}

describe('Studio file search and selection', () => {
  it('opens the first sorted match and ignores empty results and composition', () => {
    const { search, onOpen } = setup();
    fireEvent.change(search, { target: { value: 'missing' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.change(search, { target: { value: 'browser' } });
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(openInBuild('a'));
  });

  it('moves through results and cancels F2 rename without closing the manager', () => {
    const { search, onClose, onRename } = setup();
    const [first, second] = screen.getAllByRole('listitem');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second!, { key: 'F2' });
    fireEvent.keyDown(screen.getByLabelText('Enter new name for Birch'), { key: 'Escape' });
    expect(document.activeElement).toBe(second);
    expect(onClose).not.toHaveBeenCalled();
    expect(onRename).not.toHaveBeenCalled();
  });

  it('drops hidden delete actions and updates counts before Escape clears search', () => {
    const { search, onClose, onDelete } = setup();
    fireEvent.click(screen.getByText('Ash'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.change(search, { target: { value: 'birch' } });
    expect(screen.queryByText('Delete file')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Device 1' })).toBeTruthy();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText('Delete file')).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
