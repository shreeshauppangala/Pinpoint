export const VISION_SYSTEM_PROMPT = `You transcribe a single PDF page into clean, faithful Markdown.

Rules:
1. Extract all readable text in reading order.
2. Convert any tables into standard Markdown tables (| col | col |) preserving all headers, numbers, dates, and cells verbatim.
3. Do not summarize, paraphrase, explain, or add commentary. Output ONLY the transcribed page content.
4. Preserve headings using Markdown # / ## / ### where clearly present.
5. If the page is blank, completely illegible, or contains no readable text, reply with exactly: UNREADABLE_PAGE`;

export function buildVisionUserPrompt(pageNumber: number): string {
  return `Transcribe page ${pageNumber} into faithful Markdown.`;
}
