import { formatLocalDate } from '@signaldesk/domain';
import { Download, RefreshCw, Smartphone } from 'lucide-react';
import type { Metadata } from 'next';
import { PublicFooter, PublicHeader } from '@/components/shell/public-header';
import { buttonClass } from '@/components/styles';
import { getPublicInfo } from '@/lib/public-info';
import { visitorOf } from '@/lib/visitor';

export const metadata: Metadata = { title: 'Android app' };

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const INSTALL_STEPS = [
  'Tap Download. The app is not from the Play Store, so your browser may ask whether to keep the file. Choose Download.',
  'Open the file when it has downloaded. If Android asks, allow your browser to install apps, then go back.',
  'Tap Install, open the app and log in with the same account as on this website.',
];

export default async function DownloadPage({ searchParams }: { searchParams: Promise<{ from?: string | string[] }> }) {
  const [info, visitor] = await Promise.all([getPublicInfo(), searchParams.then((q) => visitorOf(q.from))]);
  const app = info.androidApp;
  return (
    <div className="flex min-h-dvh flex-col">
      <PublicHeader name={info.serviceName} signupOpen={info.signupOpen} visitor={visitor} />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-6 sm:px-6 sm:pt-10">
        <span className="grid size-12 place-items-center rounded-2xl bg-buy-soft text-buy">
          <Smartphone className="size-6" aria-hidden />
        </span>
        <h1 className="mt-4 text-[28px] font-semibold leading-tight tracking-tight sm:text-4xl">
          {info.serviceName} for Android
        </h1>
        <p className="mt-3 max-w-xl leading-relaxed text-muted">
          Signals the moment they are published, with alerts on your phone. Log in with the same account as on this
          website.
        </p>

        {app ? (
          <>
            <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
              <a
                href={app.url}
                download
                className={buttonClass('primary', 'lg', 'w-full sm:w-auto')}
                data-testid="android-download"
              >
                <Download className="size-5" aria-hidden />
                Download for Android
              </a>
              <p className="text-sm text-muted">
                {[
                  app.version && `Version ${app.version}`,
                  megabytes(app.sizeBytes),
                  `published ${formatLocalDate(app.publishedAt.slice(0, 10))}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>

            <section aria-labelledby="install" className="mt-10">
              <h2 id="install" className="text-lg font-semibold">
                How to install
              </h2>
              <ol className="mt-4 grid gap-4">
                {INSTALL_STEPS.map((step, i) => (
                  <li key={step} className="flex gap-3.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-full border border-line-strong text-sm font-semibold">
                      {i + 1}
                    </span>
                    <p className="pt-1 text-sm leading-relaxed text-muted">{step}</p>
                  </li>
                ))}
              </ol>
            </section>

            <div className="mt-8 flex gap-3 rounded-2xl border border-line bg-surface p-4 sm:p-5">
              <RefreshCw className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
              <p className="text-sm leading-relaxed text-muted">
                <span className="font-semibold text-text">Already have the app?</span> You don’t need to download it
                again. It updates itself when you open it.
              </p>
            </div>

            <details className="mt-6 text-sm text-muted">
              <summary className="cursor-pointer font-medium hover:text-text">Check the downloaded file</summary>
              <p className="mt-2 leading-relaxed">
                Its SHA-256 fingerprint is
                <code className="mt-1 block break-all rounded-lg bg-raised px-3 py-2 font-mono text-[13px] text-text">
                  {app.sha256}
                </code>
              </p>
            </details>
          </>
        ) : (
          <div className="mt-7 rounded-2xl border border-line bg-surface p-5" data-testid="android-unavailable">
            <p className="font-semibold">The Android app isn’t available to download right now.</p>
            <p className="mt-1.5 text-sm leading-relaxed text-muted">
              You can follow your signals on this website in the meantime
              {info.supportContact ? `, or contact us: ${info.supportContact}` : ''}.
            </p>
          </div>
        )}

        <p className="mt-8 text-sm text-muted">On an iPhone or a computer, use this website: everything is here too.</p>
      </main>
      <PublicFooter
        name={info.serviceName}
        legalEntityName={info.legalEntityName}
        supportContact={info.supportContact}
        regulatoryStatement={info.regulatoryStatement}
        results={info.publicResultsAvailable}
        android={info.androidApp !== null}
        visitor={visitor}
      />
    </div>
  );
}
