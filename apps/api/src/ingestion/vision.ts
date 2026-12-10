import { PDFDocument } from 'pdf-lib';
import type { DocumentWarning } from '@askmydocs/shared';
import type { VisionProvider } from '../providers/llm.js';
import type { ParsedPage } from './parse.js';

export interface VisionEnrichmentResult {
  pages: ParsedPage[];
  warnings: DocumentWarning[];
}

export async function enrichPagesWithVision(options: {
  pdfBuffer: Buffer;
  pages: ParsedPage[];
  visionProvider: VisionProvider | null;
  maxVisionPages: number;
}): Promise<VisionEnrichmentResult> {
  const { pdfBuffer, pages, visionProvider, maxVisionPages } = options;
  const warnings: DocumentWarning[] = [];
  const enrichedPages: ParsedPage[] = pages.map((p) => ({ ...p }));

  const flagged = enrichedPages.filter((p) => p.needsVision);
  if (flagged.length === 0) {
    return { pages: enrichedPages, warnings };
  }

  let srcPdf: PDFDocument | null = null;
  if (visionProvider) {
    srcPdf = await PDFDocument.load(pdfBuffer);
  }

  let visionCalls = 0;

  for (const page of enrichedPages) {
    if (!page.needsVision) {
      continue;
    }

    if (!visionProvider || !srcPdf) {
      if (page.text.trim().length < 40) {
        warnings.push({
          code: 'UNREADABLE_PAGE',
          page: page.pageNumber,
          message: `Page ${page.pageNumber} has little or no extractable text and vision fallback is not configured.`,
        });
      } else {
        warnings.push({
          code: 'VISION_UNAVAILABLE',
          page: page.pageNumber,
          message: `Page ${page.pageNumber} may contain tables, but vision fallback is not configured; native text was kept.`,
        });
      }
      continue;
    }

    if (visionCalls >= maxVisionPages) {
      warnings.push({
        code: 'VISION_CAP_EXCEEDED',
        page: page.pageNumber,
        message: `Page ${page.pageNumber} skipped vision extraction because the per-document cap (${maxVisionPages}) was reached.`,
      });
      if (page.text.trim().length < 40) {
        warnings.push({
          code: 'UNREADABLE_PAGE',
          page: page.pageNumber,
          message: `Page ${page.pageNumber} could not be read without vision extraction.`,
        });
      }
      continue;
    }

    visionCalls += 1;

    try {
      const singlePageDoc = await PDFDocument.create();
      const [copied] = await singlePageDoc.copyPages(srcPdf, [page.pageNumber - 1]);
      if (!copied) {
        throw new Error(`Missing page ${page.pageNumber} in PDF`);
      }
      singlePageDoc.addPage(copied);
      const singlePageBytes = await singlePageDoc.save();

      const markdown = await visionProvider.extractPageMarkdown(singlePageBytes, page.pageNumber);
      const trimmed = markdown.trim();

      if (trimmed === 'UNREADABLE_PAGE' || trimmed.length === 0) {
        if (page.text.trim().length < 10) {
          page.text = '';
          warnings.push({
            code: 'UNREADABLE_PAGE',
            page: page.pageNumber,
            message: `Page ${page.pageNumber} could not be read.`,
          });
        }
      } else {
        page.text = trimmed;
      }
    } catch {
      if (page.text.trim().length < 40) {
        warnings.push({
          code: 'UNREADABLE_PAGE',
          page: page.pageNumber,
          message: `Page ${page.pageNumber} failed vision extraction and had insufficient native text.`,
        });
      } else {
        warnings.push({
          code: 'VISION_FAILED',
          page: page.pageNumber,
          message: `Vision extraction failed on page ${page.pageNumber}; native text was kept.`,
        });
      }
    }
  }

  return { pages: enrichedPages, warnings };
}
