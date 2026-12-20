import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Injectable } from '@nestjs/common';
import type { AndroidAppDownload } from '@signaldesk/domain';
import { publishedAt } from '../app-updates/app-updates.service.js';
import { log } from '../common/log.js';
import { env } from '../config/env.js';

/**
 * The Android app as a file to download from the website, for phones that do not have it yet. Installed apps never
 * need it again: they take new screens and wording as over-the-air updates (AppUpdatesService).
 *
 * Each APK is published to its own folder, under another name first and then renamed into place, so a half-copied
 * file is never offered:
 *   <APP_DOWNLOADS_DIR>/android/<UTC time, e.g. 20261220T160000Z>/app.apk
 * with an optional release.json beside it, {"version": "1.0.0"}. The newest folder holding an APK is the one offered.
 * Older folders keep working at their own address until they are deleted.
 */

const FOLDER = /^\d{8}T\d{6}Z$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/;
export const APK_FILE = 'app.apk';

export interface AndroidRelease {
  folder: string;
  path: string;
  sizeBytes: number;
  sha256: string;
  version: string | null;
  publishedAt: string;
}

/** What the website shows. The address is a path on this site. */
export function describeRelease(release: AndroidRelease): AndroidAppDownload {
  return {
    version: release.version,
    sizeBytes: release.sizeBytes,
    sha256: release.sha256,
    publishedAt: release.publishedAt,
    url: `/api/v1/app-downloads/android/${release.folder}/${APK_FILE}`,
  };
}

function hashFile(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('error', fail)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => done(hash.digest('hex')));
  });
}

@Injectable()
export class AppDownloadsService {
  private readonly root = env.APP_DOWNLOADS_DIR ? resolve(env.APP_DOWNLOADS_DIR, 'android') : null;
  /** Hashing a large file takes a moment, so each one is hashed once, keyed by folder, size and change time. */
  private readonly hashes = new Map<string, Promise<string>>();

  /** The APK the website offers: the newest folder that holds one. Null when there is none. */
  async latestAndroid(): Promise<AndroidRelease | null> {
    if (!this.root) return null;
    let folders: string[];
    try {
      folders = (await readdir(this.root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && FOLDER.test(entry.name))
        .map((entry) => entry.name)
        .sort()
        .reverse();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log('warn', 'app_downloads_unreadable', { reason: (error as Error).message });
      }
      return null;
    }
    for (const folder of folders) {
      const release = await this.release(folder);
      if (release) return release;
    }
    return null;
  }

  /** One published APK by its folder name, newest or not. */
  async android(folder: string): Promise<AndroidRelease | null> {
    if (!this.root || !FOLDER.test(folder)) return null;
    return this.release(folder);
  }

  private async release(folder: string): Promise<AndroidRelease | null> {
    const root = this.root;
    if (!root) return null;
    const path = join(root, folder, APK_FILE);
    let info;
    try {
      info = await stat(path);
    } catch {
      return null;
    }
    if (!info.isFile() || info.size === 0) return null;
    const key = `${folder}:${info.size}:${info.mtimeMs}`;
    let sha256 = this.hashes.get(key);
    if (!sha256) {
      sha256 = hashFile(path);
      this.hashes.set(key, sha256);
      sha256.catch(() => this.hashes.delete(key));
    }
    return {
      folder,
      path,
      sizeBytes: info.size,
      sha256: await sha256,
      version: await this.version(join(root, folder, 'release.json')),
      publishedAt: publishedAt(folder),
    };
  }

  private async version(path: string): Promise<string | null> {
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown };
      return typeof parsed.version === 'string' && VERSION.test(parsed.version) ? parsed.version : null;
    } catch {
      return null;
    }
  }
}
