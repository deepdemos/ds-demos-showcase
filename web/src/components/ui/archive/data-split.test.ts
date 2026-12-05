import { describe, expect, it } from 'vitest';
import { createArchiveStore, normalizeArchiveDataset, resolveRecordPrompt } from './data.ts';

describe('archive data split', () => {
  it('preserves duplicate ID normalization and stable ID eligibility', () => {
    const normalized = normalizeArchiveDataset([
      { id: 'same', title: 'First' },
      { id: 'same', title: 'Second' },
    ]);

    expect(normalized.records.map((record) => record.id)).toEqual(['same', 'same-2']);
    expect(normalized.stableIds.size).toBe(0);
  });

  it('keeps real zero stats and leaves absent stats undefined', () => {
    const store = createArchiveStore([
      { id: 'known-zero', title: 'Known', stats: { downloads: 0, comments: 0 } },
      { id: 'unknown', title: 'Unknown' },
    ]);

    expect(store.records[0].stats).toEqual({ downloads: 0, comments: 0 });
    expect(store.records[1].stats).toBeUndefined();
  });

  it('distinguishes a missing author from an author named anonymous', () => {
    const store = createArchiveStore([
      { id: 'without-author', title: 'Without author', lead: ' ' },
      { id: 'with-author', title: 'With author', lead: ' anonymous ' },
    ]);

    expect(store.records.map((record) => record.lead)).toEqual(['', 'anonymous']);
  });

  it('continues trimming record prompts through the public helper', () => {
    expect(
      resolveRecordPrompt({
        id: 'prompt',
        title: 'Prompt',
        en: 'untagged',
        department: 'untagged',
        category: 'category',
        date: '0000-00-00',
        lead: 'anonymous',
        clearance: 'WEB',
        abstract: 'abstract',
        prompt: '  first turn  ',
        findings: [],
        source: '',
      }),
    ).toBe('first turn');
  });
});
