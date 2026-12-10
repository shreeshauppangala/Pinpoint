import { z } from 'zod';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    MONGODB_URI: z
      .string()
      .min(1)
      .default('mongodb://localhost:27017/askmydocs?directConnection=true'),
    SESSION_SECRET: z.string().min(1).default('dev-session-secret-change-in-prod'),
    ANTHROPIC_API_KEY: z.string().default(''),
    OPENAI_API_KEY: z.string().default(''),
    ANSWER_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    REWRITE_MODEL: z.string().min(1).default('claude-haiku-5-5'),
    VISION_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
    EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
    EMBEDDING_DIMS: z.coerce.number().int().positive().default(1536),
    MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.62),
    MAX_FILE_MB: z.coerce.number().positive().default(25),
    MAX_PAGES: z.coerce.number().int().positive().default(200),
    MAX_VISION_PAGES: z.coerce.number().int().positive().default(40),
    MAX_DOCS_PER_USER: z.coerce.number().int().positive().default(100),
    STORAGE_DIR: z.string().min(1).default('/data/files'),
    WEB_ORIGIN: z.string().url().default('http://localhost:3000'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (
        env.SESSION_SECRET === 'change-me' ||
        env.SESSION_SECRET === 'dev-session-secret-change-in-prod' ||
        env.SESSION_SECRET.length < 32
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SESSION_SECRET'],
          message: 'SESSION_SECRET must be at least 32 non-default characters in production',
        });
      }
    }
  });

export type AppConfig = z.infer<typeof EnvSchema>;

export function loadConfig(rawEnv: NodeJS.ProcessEnv = process.env): AppConfig {
  return EnvSchema.parse(rawEnv);
}
