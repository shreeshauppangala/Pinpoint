import pino, { type Logger } from 'pino';
import type { AppConfig } from './config.js';

export function createLogger(config: Pick<AppConfig, 'LOG_LEVEL' | 'NODE_ENV'>): Logger {
  return pino({
    level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.tokenHash',
        '*.apiKey',
        '*.ANTHROPIC_API_KEY',
        '*.OPENAI_API_KEY',
        '*.SESSION_SECRET',
        '*.content',
        '*.question',
        '*.answer',
        '*.snippet',
      ],
      censor: '[REDACTED]',
    },
  });
}
