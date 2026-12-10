import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

describe('loadConfig', () => {
  it('loads valid defaults in development/test', () => {
    const config = loadConfig({ NODE_ENV: 'test' });
    expect(config.PORT).toBe(4000);
    expect(config.ANSWER_MODEL).toBe('gemini-3.5-flash');
    expect(config.REWRITE_MODEL).toBe('gemini-3.5-flash-lite');
    expect(config.VISION_MODEL).toBe('gemini-3.5-flash');
    expect(config.EMBEDDING_MODEL).toBe('gemini-embedding-001');
    expect(config.EMBEDDING_DIMS).toBe(1536);
    expect(config.MIN_SIMILARITY).toBe(0.62);
    expect(config.MAX_FILE_MB).toBe(25);
    expect(config.MAX_PAGES).toBe(200);
    expect(config.MAX_VISION_PAGES).toBe(40);
    expect(config.MAX_DOCS_PER_USER).toBe(100);
  });

  it('rejects default SESSION_SECRET in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        SESSION_SECRET: 'change-me',
      }),
    ).toThrow(/SESSION_SECRET/);
  });

  it('rejects out-of-range MIN_SIMILARITY', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'test',
        MIN_SIMILARITY: '1.5',
      }),
    ).toThrow();
  });
});
