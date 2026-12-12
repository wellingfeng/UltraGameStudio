import { describe, expect, it } from 'vitest';
import {
  previewTabStripIds,
  reorderPreviewTabOrder,
  useFilePreviewTabs,
} from './filePreviewTabs';
import type { FilePreviewTab } from './filePreviewTabs';

function fileTab(name: string): Omit<FilePreviewTab, 'id'> {
  return {
    ref: { path: `E:/Docs/${name}`, basename: name },
    cwd: 'E:/Docs',
    previewFile: async () => {
      throw new Error('unused');
    },
    diffEnabled: false,
    canOpenExternally: true,
  };
}

describe('preview tab reorder', () => {
  it('moves a visible tab to the drop index and keeps hidden ids in place', () => {
    expect(
      reorderPreviewTabOrder(['a.md', 'hidden', 'b.md', 'c.md'], ['a.md', 'b.md', 'c.md'], 'c.md', 0),
    ).toEqual(['c.md', 'hidden', 'a.md', 'b.md']);
  });

  it('falls back to the visible strip when tabOrder is empty', () => {
    expect(reorderPreviewTabOrder([], ['a.md', 'b.md'], 'b.md', 0)).toEqual(['b.md', 'a.md']);
  });

  it('reorders opened file tabs in the store strip', () => {
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
    useFilePreviewTabs.getState().open(fileTab('a.md'));
    useFilePreviewTabs.getState().open(fileTab('b.md'));
    const secondId = useFilePreviewTabs.getState().tabs[1].id;

    useFilePreviewTabs.getState().reorder(secondId, 0);

    const state = useFilePreviewTabs.getState();
    expect(previewTabStripIds(state).map((id) => state.tabs.find((tab) => tab.id === id)?.ref.basename)).toEqual([
      'b.md',
      'a.md',
    ]);
  });

  it('lets a file tab move past an expanded browser tab', () => {
    useFilePreviewTabs.setState(useFilePreviewTabs.getInitialState());
    useFilePreviewTabs.getState().open(fileTab('notes.md'));
    useFilePreviewTabs.getState().openBrowser();
    const fileId = useFilePreviewTabs.getState().tabs[0].id;
    const browserId = useFilePreviewTabs.getState().browserTabs[0].id;
    expect(previewTabStripIds(useFilePreviewTabs.getState())).toEqual([fileId, browserId]);

    useFilePreviewTabs.getState().reorder(fileId, 1);

    expect(previewTabStripIds(useFilePreviewTabs.getState())).toEqual([browserId, fileId]);
  });
});
