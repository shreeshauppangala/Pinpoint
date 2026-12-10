import { randomUUID } from 'node:crypto';
import type { ChunkDoc } from '../db/collections.js';
import type { ParsedPage } from './parse.js';

export type UnassignedChunk = Omit<ChunkDoc, 'userId'>;

const TARGET_TOKENS = 500;
const OVERLAP_TOKENS = 60;
const MAX_TABLE_TOKENS = 800;

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

interface Block {
  kind: 'text' | 'table';
  content: string;
  section?: string;
  pageNumber: number;
}

function isTableLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length >= 3;
}

function isTableSeparatorLine(line: string): boolean {
  return /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(line.trim());
}

function extractHeading(line: string): string | undefined {
  const mdMatch = /^#{1,4}\s+(.+)$/.exec(line.trim());
  if (mdMatch?.[1]) {
    return mdMatch[1].trim();
  }
  const trimmed = line.trim();
  if (
    trimmed.length >= 3 &&
    trimmed.length <= 80 &&
    /^[A-Z0-9][A-Z0-9\s:&/-]+$/.test(trimmed) &&
    /[A-Z]{2,}/.test(trimmed)
  ) {
    return trimmed;
  }
  return undefined;
}

function splitPageIntoBlocks(
  pageNumber: number,
  text: string,
  initialSection?: string,
): { blocks: Block[]; lastSection?: string } {
  const lines = text.split('\n');
  const blocks: Block[] = [];
  let currentSection = initialSection;
  let textLines: string[] = [];
  let i = 0;

  const flushText = () => {
    const joined = textLines.join('\n').trim();
    if (joined) {
      blocks.push({
        kind: 'text',
        content: joined,
        section: currentSection,
        pageNumber,
      });
    }
    textLines = [];
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const nextLine = lines[i + 1] ?? '';

    // Detect Markdown table (header + separator, or 2+ consecutive pipe lines)
    if (isTableLine(line) && (isTableSeparatorLine(nextLine) || isTableLine(nextLine))) {
      flushText();
      const tableLines: string[] = [line.trim()];
      i += 1;
      while (i < lines.length && isTableLine(lines[i] ?? '')) {
        tableLines.push((lines[i] ?? '').trim());
        i += 1;
      }
      blocks.push({
        kind: 'table',
        content: tableLines.join('\n'),
        section: currentSection,
        pageNumber,
      });
      continue;
    }

    const heading = extractHeading(line);
    if (heading) {
      flushText();
      currentSection = heading;
      textLines.push(line.trim());
      i += 1;
      continue;
    }

    if (line.trim() === '') {
      flushText();
      i += 1;
      continue;
    }

    textLines.push(line);
    i += 1;
  }

  flushText();
  return { blocks, lastSection: currentSection };
}

function splitOversizedTable(tableMarkdown: string): string[] {
  if (estimateTokenCount(tableMarkdown) <= MAX_TABLE_TOKENS) {
    return [tableMarkdown];
  }

  const rows = tableMarkdown.split('\n').filter((r) => r.trim().length > 0);
  if (rows.length <= 2) {
    return [tableMarkdown];
  }

  const hasSeparator = rows[1] ? isTableSeparatorLine(rows[1]) : false;
  const headerRows = hasSeparator ? [rows[0]!, rows[1]!] : [rows[0]!];
  const bodyRows = hasSeparator ? rows.slice(2) : rows.slice(1);
  const headerBlock = headerRows.join('\n');
  const headerTokens = estimateTokenCount(headerBlock);

  const pieces: string[] = [];
  let currentBody: string[] = [];
  let currentTokens = headerTokens;

  for (const row of bodyRows) {
    const rowTokens = estimateTokenCount(row);
    if (currentBody.length > 0 && currentTokens + rowTokens > MAX_TABLE_TOKENS) {
      pieces.push([headerBlock, ...currentBody].join('\n'));
      currentBody = [row];
      currentTokens = headerTokens + rowTokens;
    } else {
      currentBody.push(row);
      currentTokens += rowTokens;
    }
  }

  if (currentBody.length > 0) {
    pieces.push([headerBlock, ...currentBody].join('\n'));
  }

  return pieces.length > 0 ? pieces : [tableMarkdown];
}

function takeTailOverlap(text: string, overlapTokens: number): string {
  const maxChars = overlapTokens * 4;
  if (text.length <= maxChars) {
    return text;
  }
  const slice = text.slice(-maxChars);
  const firstSpace = slice.indexOf(' ');
  return firstSpace > 0 ? slice.slice(firstSpace + 1).trim() : slice.trim();
}

function splitLongText(text: string, targetTokens: number): string[] {
  if (estimateTokenCount(text) <= targetTokens) {
    return [text];
  }
  const maxChars = targetTokens * 4;
  const sentences = text.split(/(?<=[.!?])\s+/);
  const parts: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        parts.push(current.trim());
        current = '';
      }
      for (let idx = 0; idx < sentence.length; idx += maxChars) {
        parts.push(sentence.slice(idx, idx + maxChars).trim());
      }
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (current && candidate.length > maxChars) {
      parts.push(current.trim());
      current = sentence;
    } else {
      current = candidate;
    }
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

export function chunkDocumentPages(documentId: string, pages: ParsedPage[]): UnassignedChunk[] {
  const blocks: Block[] = [];
  let activeSection: string | undefined;

  for (const page of pages) {
    if (!page.text.trim()) {
      continue;
    }
    const parsed = splitPageIntoBlocks(page.pageNumber, page.text, activeSection);
    blocks.push(...parsed.blocks);
    activeSection = parsed.lastSection;
  }

  const chunks: UnassignedChunk[] = [];
  let ordinal = 0;

  let textBuffer = '';
  let textPageStart = 0;
  let textPageEnd = 0;
  let textSection: string | undefined;

  const pushChunk = (chunk: Omit<UnassignedChunk, '_id' | 'documentId' | 'active' | 'ordinal'>) => {
    chunks.push({
      _id: randomUUID(),
      documentId,
      active: false,
      ordinal,
      ...chunk,
    });
    ordinal += 1;
  };

  const flushTextBuffer = (carryOverlap: boolean) => {
    const trimmed = textBuffer.trim();
    if (!trimmed) {
      textBuffer = '';
      return;
    }
    pushChunk({
      pageStart: textPageStart,
      pageEnd: textPageEnd,
      section: textSection,
      kind: 'text',
      content: trimmed,
      tokenCount: estimateTokenCount(trimmed),
      embedding: [],
    });
    if (carryOverlap) {
      textBuffer = takeTailOverlap(trimmed, OVERLAP_TOKENS);
      textPageStart = textPageEnd;
    } else {
      textBuffer = '';
      textPageStart = 0;
      textPageEnd = 0;
    }
  };

  for (const block of blocks) {
    if (block.kind === 'table') {
      flushTextBuffer(false);
      const tablePieces = splitOversizedTable(block.content);
      for (const piece of tablePieces) {
        pushChunk({
          pageStart: block.pageNumber,
          pageEnd: block.pageNumber,
          section: block.section,
          kind: 'table',
          content: piece,
          tokenCount: estimateTokenCount(piece),
          embedding: [],
        });
      }
      continue;
    }

    const pieces = splitLongText(block.content, TARGET_TOKENS);
    for (const piece of pieces) {
      if (!textBuffer) {
        textBuffer = piece;
        textPageStart = block.pageNumber;
        textPageEnd = block.pageNumber;
        textSection = block.section;
        continue;
      }

      const candidate = `${textBuffer}\n\n${piece}`;
      if (estimateTokenCount(candidate) > TARGET_TOKENS) {
        flushTextBuffer(true);
        textBuffer = textBuffer ? `${textBuffer}\n\n${piece}` : piece;
        if (!textPageStart) {
          textPageStart = block.pageNumber;
        }
        textPageEnd = block.pageNumber;
        textSection = block.section ?? textSection;
      } else {
        textBuffer = candidate;
        textPageEnd = block.pageNumber;
        textSection = block.section ?? textSection;
      }
    }
  }

  flushTextBuffer(false);
  return chunks;
}
