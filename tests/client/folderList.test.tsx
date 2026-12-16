// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FolderList } from '@/components/FolderList';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

describe('FolderList', () => {
  it('shows a locked folder as "the repo (read-only)" with no switch and no remove button', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(<FolderList onChange={() => {}} folders={[
        { path: '/clone/r', writable: false, locked: true }, { path: '/code/a', writable: false }]} />);
    });
    const rows = host.querySelectorAll('li.folder-row');
    expect(rows[0].textContent).toContain('the repo (read-only)');
    expect(rows[0].querySelector('input[type=checkbox]')).toBeNull();
    expect(rows[0].querySelector('button')).toBeNull();
    expect(rows[1].querySelector('input[type=checkbox]')).not.toBeNull();
    expect(rows[1].querySelector('button')).not.toBeNull();
  });
});
