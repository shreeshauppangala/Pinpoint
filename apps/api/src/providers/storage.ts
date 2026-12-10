import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SAFE_KEY_RE = /^[a-zA-Z0-9._-]+$/;

export interface StorageAdapter {
  putFromFile(key: string, sourcePath: string): Promise<void>;
  putBuffer(key: string, data: Buffer): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
  getReadStream(key: string): NodeJS.ReadableStream;
  delete(key: string): Promise<void>;
}

export class LocalStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveKeyPath(key: string): string {
    if (!SAFE_KEY_RE.test(key) || key === '.' || key === '..') {
      throw new Error('Invalid storage key');
    }
    const target = path.resolve(this.baseDir, key);
    if (!target.startsWith(`${this.baseDir}${path.sep}`)) {
      throw new Error('Storage path traversal rejected');
    }
    return target;
  }

  async putFromFile(key: string, sourcePath: string): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const dest = this.resolveKeyPath(key);
    try {
      await rename(sourcePath, dest);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EXDEV') {
        await copyFile(sourcePath, dest);
        await unlink(sourcePath);
        return;
      }
      throw err;
    }
  }

  async putBuffer(key: string, data: Buffer): Promise<void> {
    await mkdir(this.baseDir, { recursive: true });
    const dest = this.resolveKeyPath(key);
    await writeFile(dest, data);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const target = this.resolveKeyPath(key);
    return readFile(target);
  }

  getReadStream(key: string): NodeJS.ReadableStream {
    const target = this.resolveKeyPath(key);
    return createReadStream(target);
  }

  async delete(key: string): Promise<void> {
    const target = this.resolveKeyPath(key);
    try {
      await unlink(target);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}
