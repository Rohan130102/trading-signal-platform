import { Controller, Get, Header, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { notFound, Public, Summary } from '../common/http.js';
import { SettingsService } from '../settings/settings.service.js';
import { type AndroidRelease, APK_FILE, AppDownloadsService, describeRelease } from './app-downloads.service.js';

/** The Android app to download from the website. Public: anyone may install it, and signing in decides the rest. */
@Controller('app-downloads')
@Public()
export class AppDownloadsController {
  constructor(
    private readonly downloads: AppDownloadsService,
    private readonly settings: SettingsService,
  ) {}

  @Get('android')
  @Header('Cache-Control', 'public, max-age=60')
  @Summary('The Android app the website offers: version, size, SHA-256 and address. 404 when there is none.')
  async android() {
    const release = await this.downloads.latestAndroid();
    if (!release) throw notFound();
    return describeRelease(release);
  }

  @Get('android/latest')
  @Summary('Sends the browser to the newest APK. 404 when there is none.')
  async latest(@Res() res: Response): Promise<void> {
    const release = await this.downloads.latestAndroid();
    if (!release) throw notFound();
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.redirect(302, describeRelease(release).url);
  }

  @Get('android/:folder/:file')
  @Summary('One published APK. Its address never changes, and the website shows its SHA-256.')
  async file(@Param('folder') folder: string, @Param('file') file: string, @Res() res: Response): Promise<void> {
    if (file !== APK_FILE) throw notFound();
    const release = await this.downloads.android(folder);
    if (!release) throw notFound();
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${await this.fileName(release)}"`);
    // Each folder is published once and never changed.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    await new Promise<void>((done, fail) =>
      res.sendFile(
        release.path,
        { dotfiles: 'deny', headers: { 'Content-Type': 'application/vnd.android.package-archive' } },
        // A phone that stops a download half-way is not an error: the answer has already started.
        (error) => (error && !res.headersSent ? fail(error) : done()),
      ),
    );
  }

  /** SignalEx-1.0.0.apk: the service's name as the Master Admin set it, in letters and digits only. */
  private async fileName(release: AndroidRelease): Promise<string> {
    const { serviceName } = await this.settings.get();
    const name =
      serviceName
        .normalize('NFKD')
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'app';
    return `${name}${release.version ? `-${release.version}` : ''}.apk`;
  }
}
