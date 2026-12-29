import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

@Injectable()
export class StorageService {
  public readonly storageRoot: string;

  constructor() {
    this.storageRoot = resolve(process.env.STORAGE_ROOT ?? './.appsentinel-data/storage');
    mkdirSync(this.storageRoot, { recursive: true });
  }

  buildArtifactStorageKey(organizationId: string, artifactId: string): string {
    const safeOrg = organizationId.replace(/[^a-zA-Z0-9-]/g, '');
    const safeArt = artifactId.replace(/[^a-zA-Z0-9-]/g, '');
    return `org_${safeOrg}/art_${safeArt}.apk`;
  }

  resolveSafePath(storageKey: string): string {
    const full = resolve(this.storageRoot, storageKey);
    if (!full.startsWith(this.storageRoot + '/') && full !== this.storageRoot) {
      throw new Error('PATH_TRAVERSAL_BLOCKED');
    }
    return full;
  }

  writeArtifact(storageKey: string, data: Buffer): { sha256: string; sizeBytes: number; fullPath: string } {
    const fullPath = this.resolveSafePath(storageKey);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, data, { mode: 0o600 });
    const sha256 = createHash('sha256').update(data).digest('hex');
    return { sha256, sizeBytes: data.length, fullPath };
  }

  statArtifact(storageKey: string): { exists: boolean; sizeBytes: number; fullPath: string } {
    const fullPath = this.resolveSafePath(storageKey);
    if (!existsSync(fullPath)) {
      return { exists: false, sizeBytes: 0, fullPath };
    }
    const st = statSync(fullPath);
    return { exists: true, sizeBytes: st.size, fullPath };
  }

  readHeaderBytes(storageKey: string, maxBytes: number = 16): Buffer {
    const fullPath = this.resolveSafePath(storageKey);
    const buf = readFileSync(fullPath);
    return buf.subarray(0, maxBytes);
  }

  deleteArtifact(storageKey: string): void {
    const fullPath = this.resolveSafePath(storageKey);
    if (existsSync(fullPath)) {
      rmSync(fullPath, { force: true });
    }
  }
}
