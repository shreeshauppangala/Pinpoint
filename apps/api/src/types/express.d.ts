import type { UserPublic } from '@askmydocs/shared';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      user?: UserPublic;
      sessionTokenHash?: string;
    }
  }
}

export {};
