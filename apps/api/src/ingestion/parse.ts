import { getDocumentProxy } from 'unpdf';

export interface ParsedPage {
  pageNumber: number;
  text: string;
  tableLikelihood: number;
  needsVision: boolean;
}

export interface ParsedDocument {
  pageCount: number;
  pages: ParsedPage[];
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
}

const MIN_TEXT_CHARS_FOR_NATIVE = 40;
const TABLE_LIKELIHOOD_THRESHOLD = 0.45;
const LOGICAL_TEXT_PAGE_CHARS = 3000;

export function scoreTableLikelihood(lines: PositionedItem[][]): number {
  const nonEmptyLines = lines.filter((line) => line.some((item) => item.str.trim().length > 0));
  if (nonEmptyLines.length < 3) {
    return 0;
  }

  let multiColumnLines = 0;
  let numericTokens = 0;
  let totalTokens = 0;
  const columnXPositions: number[] = [];

  for (const line of nonEmptyLines) {
    const sorted = line.slice().sort((a, b) => a.x - b.x);
    let bigGaps = 0;
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      if (prev && curr) {
        const gap = curr.x - (prev.x + prev.width);
        if (gap > 14) {
          bigGaps += 1;
          columnXPositions.push(Math.round(curr.x / 10) * 10);
        }
      }
    }

    if (bigGaps >= 1 && sorted.length >= 2) {
      multiColumnLines += 1;
    }

    for (const item of sorted) {
      const tokens = item.str.trim().split(/\s+/).filter(Boolean);
      for (const token of tokens) {
        totalTokens += 1;
        if (/^[$€£¥+-]?\d[\d,./%-]*$/.test(token)) {
          numericTokens += 1;
        }
      }
    }
  }

  const multiColRatio = multiColumnLines / nonEmptyLines.length;
  const numericRatio = totalTokens > 0 ? numericTokens / totalTokens : 0;

  // Count how many column starts align across multiple rows
  const xFreq = new Map<number, number>();
  for (const x of columnXPositions) {
    xFreq.set(x, (xFreq.get(x) ?? 0) + 1);
  }
  const alignedColumns = Array.from(xFreq.values()).filter((count) => count >= 3).length;
  const alignmentScore = Math.min(1, alignedColumns / 3);

  const score = 0.45 * multiColRatio + 0.35 * alignmentScore + 0.2 * Math.min(1, numericRatio * 3);
  return Math.min(1, Number(score.toFixed(3)));
}

function groupItemsIntoLines(items: PositionedItem[]): PositionedItem[][] {
  if (items.length === 0) {
    return [];
  }

  // PDF y-axis increases upwards, so sort descending by y then ascending by x
  const sorted = items.slice().sort((a, b) => (Math.abs(b.y - a.y) > 3 ? b.y - a.y : a.x - b.x));

  const lines: PositionedItem[][] = [];
  let currentLine: PositionedItem[] = [];
  let currentY: number | null = null;

  for (const item of sorted) {
    if (currentY === null || Math.abs(item.y - currentY) <= 3) {
      currentLine.push(item);
      if (currentY === null) {
        currentY = item.y;
      }
    } else {
      lines.push(currentLine);
      currentLine = [item];
      currentY = item.y;
    }
  }
  if (currentLine.length > 0) {
    lines.push(currentLine);
  }

  return lines;
}

function renderLinesAsText(lines: PositionedItem[][]): string {
  return lines
    .map((line) => {
      const sorted = line.slice().sort((a, b) => a.x - b.x);
      let out = '';
      for (let i = 0; i < sorted.length; i += 1) {
        const curr = sorted[i];
        if (!curr) continue;
        const text = curr.str;
        if (i === 0) {
          out += text;
          continue;
        }
        const prev = sorted[i - 1];
        if (prev) {
          const gap = curr.x - (prev.x + prev.width);
          if (gap > 16) {
            out += '  ';
          } else if (gap > 2 && !out.endsWith(' ') && !text.startsWith(' ')) {
            out += ' ';
          }
        }
        out += text;
      }
      return out.trimEnd();
    })
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

export function splitPlainTextIntoPages(rawText: string): ParsedDocument {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return {
      pageCount: 1,
      pages: [{ pageNumber: 1, text: '', tableLikelihood: 0, needsVision: false }],
    };
  }

  const paragraphs = normalized.split(/\n{2,}/);
  const pages: ParsedPage[] = [];
  let buffer = '';
  let pageNumber = 1;

  for (const para of paragraphs) {
    const candidate = buffer ? `${buffer}\n\n${para}` : para;
    if (buffer && candidate.length > LOGICAL_TEXT_PAGE_CHARS) {
      pages.push({
        pageNumber,
        text: buffer.trim(),
        tableLikelihood: 0,
        needsVision: false,
      });
      pageNumber += 1;
      buffer = para;
    } else {
      buffer = candidate;
    }
  }

  if (buffer.trim().length > 0) {
    pages.push({
      pageNumber,
      text: buffer.trim(),
      tableLikelihood: 0,
      needsVision: false,
    });
  }

  return { pageCount: pages.length, pages };
}

export class DocumentParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentParseError';
  }
}

export async function parsePdfBuffer(buffer: Buffer, maxPages: number): Promise<ParsedDocument> {
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | null = null;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buffer));
    const totalPages = pdf.numPages;

    if (totalPages <= 0) {
      throw new DocumentParseError('PDF contains no pages');
    }
    if (totalPages > maxPages) {
      throw new DocumentParseError(
        `PDF has ${totalPages} pages, exceeding the limit of ${maxPages} pages`,
      );
    }

    const pages: ParsedPage[] = [];

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const positioned: PositionedItem[] = [];

      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string' && Array.isArray(item.transform)) {
          const x = Number(item.transform[4] ?? 0);
          const y = Number(item.transform[5] ?? 0);
          const width = typeof item.width === 'number' ? item.width : 0;
          if (item.str.trim().length > 0) {
            positioned.push({ str: item.str, x, y, width });
          }
        }
      }

      const lines = groupItemsIntoLines(positioned);
      const text = renderLinesAsText(lines);
      const tableLikelihood = scoreTableLikelihood(lines);
      const needsVision =
        text.trim().length < MIN_TEXT_CHARS_FOR_NATIVE ||
        tableLikelihood >= TABLE_LIKELIHOOD_THRESHOLD;

      pages.push({
        pageNumber,
        text,
        tableLikelihood,
        needsVision,
      });
    }

    return { pageCount: totalPages, pages };
  } catch (err) {
    if (err instanceof DocumentParseError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : 'Unable to parse PDF file';
    throw new DocumentParseError(`Corrupt or unreadable PDF: ${msg}`);
  } finally {
    if (pdf) {
      await pdf.loadingTask.destroy();
    }
  }
}
