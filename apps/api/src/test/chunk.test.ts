import { describe, expect, it } from 'vitest';
import { chunkDocumentPages } from '../ingestion/chunk.js';

describe('chunkDocumentPages', () => {
  it('keeps markdown tables as atomic table chunks with section metadata', () => {
    const chunks = chunkDocumentPages('doc-1', [
      {
        pageNumber: 2,
        tableLikelihood: 0.8,
        needsVision: true,
        text: [
          '# Pricing Schedule',
          '',
          'Standard pricing applies to all regions.',
          '',
          '| Tier | Monthly | Annual |',
          '| --- | --- | --- |',
          '| Starter | $29 | $290 |',
          '| Pro | $99 | $990 |',
          '',
          'Prices exclude local taxes.',
        ].join('\n'),
      },
    ]);

    expect(chunks.length).toBe(3);
    expect(chunks[0]?.kind).toBe('text');
    expect(chunks[1]?.kind).toBe('table');
    expect(chunks[1]?.section).toBe('Pricing Schedule');
    expect(chunks[1]?.pageStart).toBe(2);
    expect(chunks[1]?.content).toContain('| Starter | $29 | $290 |');
    expect(chunks[2]?.kind).toBe('text');
  });

  it('splits oversized tables by row groups and repeats the header row in every piece', () => {
    const header = '| ID | Description | Amount |';
    const sep = '| --- | --- | --- |';
    const rows: string[] = [];
    for (let i = 1; i <= 80; i += 1) {
      rows.push(
        `| ${i} | Detailed line item description number ${i} for annual audit verification | $${i * 100} |`,
      );
    }

    const chunks = chunkDocumentPages('doc-2', [
      {
        pageNumber: 5,
        tableLikelihood: 0.9,
        needsVision: true,
        text: [header, sep, ...rows].join('\n'),
      },
    ]);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.kind).toBe('table');
      expect(chunk.content.startsWith(`${header}\n${sep}\n`)).toBe(true);
    }
  });
});
