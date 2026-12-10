'use client';

import type { MessagePublic, MessageSource } from '@askmydocs/shared';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { CitationChip } from './CitationChip';
import { NotFoundNotice } from './NotFoundNotice';

const SAFE_MARKDOWN_SCHEMA = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((tag) => tag !== 'img'),
};

function injectCitationLinks(markdown: string): string {
  return markdown.replace(/\[S(\d+)\]/g, '[S$1](#citation-$1)');
}

interface MessageBubbleProps {
  message: Pick<MessagePublic, 'role' | 'content' | 'grounded' | 'sources'>;
  isStreaming?: boolean;
  onSelectSource: (source: MessageSource) => void;
}

export function MessageBubble({ message, isStreaming, onSelectSource }: MessageBubbleProps) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-2xl rounded-2xl bg-slate-900 px-4 py-3 text-sm text-white shadow-xs">
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  if (message.grounded === false && !isStreaming) {
    return (
      <div className="max-w-2xl">
        <NotFoundNotice message={message.content} />
      </div>
    );
  }

  const sourceByOrdinal = new Map<number, MessageSource>();
  for (const s of message.sources) {
    sourceByOrdinal.set(s.ordinal, s);
  }

  const transformed = injectCitationLinks(message.content);

  return (
    <div className="max-w-3xl space-y-3 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-900 shadow-xs">
      <div className="prose prose-sm max-w-none prose-slate prose-table:border-collapse prose-th:border prose-th:border-slate-300 prose-th:bg-slate-50 prose-th:px-2 prose-th:py-1 prose-td:border prose-td:border-slate-200 prose-td:px-2 prose-td:py-1">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[[rehypeSanitize, SAFE_MARKDOWN_SCHEMA]]}
          components={{
            img: () => null,
            a: ({ href, children }) => {
              if (href && href.startsWith('#citation-')) {
                const ordinal = Number.parseInt(href.slice('#citation-'.length), 10);
                if (!Number.isNaN(ordinal)) {
                  return (
                    <CitationChip
                      ordinal={ordinal}
                      source={sourceByOrdinal.get(ordinal)}
                      onSelect={onSelectSource}
                    />
                  );
                }
              }
              return (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-700 underline"
                >
                  {children}
                </a>
              );
            },
          }}
        >
          {transformed}
        </ReactMarkdown>
      </div>

      {message.sources.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
          <span className="text-xs font-medium text-slate-500">Sources:</span>
          {message.sources.map((src) => (
            <CitationChip
              key={`${src.ordinal}-${src.documentId}`}
              ordinal={src.ordinal}
              source={src}
              onSelect={onSelectSource}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
