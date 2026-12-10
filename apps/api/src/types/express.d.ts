import type { UserPublic } from '@pinpoint/shared';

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
