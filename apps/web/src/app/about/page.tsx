import { type PublicPerformanceResponse, whatsappDigits } from '@signaldesk/domain';
import {
  BellRing,
  ChevronDown,
  CircleCheck,
  Clock,
  Eye,
  Hourglass,
  Lock,
  Ruler,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Target,
} from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PerformanceTabs } from '@/components/public/performance-explorer';
import { parseFilters } from '@/components/public/record-filters';
import { LatestResults, RecordSnapshot } from '@/components/public/record-highlights';
import { AccountCta } from '@/components/shell/account-actions';
import { PublicFooter, PublicHeader } from '@/components/shell/public-header';
import { buttonClass } from '@/components/styles';
import { getPublicInfo } from '@/lib/public-info';
import { visitorOf } from '@/lib/visitor';

export const metadata: Metadata = {
  title: 'About us and our track record',
  description: 'Who we are, how a signal works, and the full record of how every signal turned out, losses included.',
};

const LIFECYCLE = [
  {
    icon: BellRing,
    title: 'Published',
    body: 'The desk sends the signal: instrument, direction, entry, targets and stop-loss, in the same clear shape every time.',
  },
  {
    icon: Hourglass,
    title: 'Awaiting entry',
    body: 'It waits for its entry level. If the entry window ends first, it is cancelled automatically and everyone is told not to enter.',
  },
  {
    icon: Clock,
    title: 'Active',
    body: 'The desk marks it active when the entry is reached. Every later change, such as a trailed stop, arrives as an update to the same trade.',
  },
  {
    icon: CircleCheck,
    title: 'Closed',
    body: 'Targets, stop-loss or a manual exit. The outcome is recorded once, and corrections are shown as corrections.',
  },
];

const PRINCIPLES = [
  {
    icon: ScrollText,
    title: 'Losses stay in the record',
    body: 'Losing trades are listed and counted like any other. The only signals left out are ones the desk withdrew, such as a test published by mistake: those are neither listed nor counted.',
  },
  {
    icon: Lock,
    title: 'Nothing is quietly edited',
    body: 'Signals and their updates are kept in order in an append-only log. A correction is a new, visible entry.',
  },
  {
    icon: Sparkles,
    title: 'Signals, not executions',
    body: 'This service communicates signals. It does not place trades, and a published signal is not anyone’s fill.',
  },
];

/** How the record is measured. Shown only with the record itself. */
const SCORING = [
  {
    icon: Ruler,
    title: 'Measured in points from the entry',
    body: 'Each result is the move from the entry to the exit, taken from the entry the desk recorded or else the signal’s own. A trade closed in parts is weighted by how much each part closed.',
  },
  {
    icon: Target,
    title: 'Win, loss or breakeven',
    body: 'Closed above water is a win, below is a loss, exactly flat is breakeven. The win rate is wins over every signal with a result, so breakevens count against it.',
  },
  {
    icon: Eye,
    title: 'The figures match the list',
    body: 'Every figure on this page is worked out from exactly the signals listed. Signals cancelled before entry are listed but had no result to measure.',
  },
  {
    icon: ShieldCheck,
    title: 'Filters choose signals, never outcomes',
    body: 'You can narrow the record by date, instrument, trade type or side. No filter can leave out the losses.',
  },
];

const FAQ_GENERAL = [
  {
    q: 'Do you place trades for me?',
    a: 'No. We publish signals only. Whether to act on one, and how, is always your own decision, in your own account.',
  },
  {
    q: 'How do signals reach me?',
    a: 'In the app and on the website the moment they are published, with phone notifications where your phone allows them. A phone can delay or block notifications, so the app is always the place to check.',
  },
];

const FAQ_RECORD = [
  {
    q: 'Are losing trades shown?',
    a: 'Yes. Every signal published to subscribers appears in the record when it finishes, whatever the outcome. Nothing has to be approved first.',
  },
  {
    q: 'Can the desk hide a bad trade?',
    a: 'The desk can withdraw a signal, for example a test published by mistake. A withdrawn signal is neither listed nor counted, so the figures always match the list, and the desk keeps a record of who withdrew it, why and how it ended.',
  },
  {
    q: 'Why are points not added across instruments?',
    a: 'A point on gold and a point on bitcoin are very different amounts of money, so a total across them would mean nothing. Each instrument has its own running total.',
  },
  {
    q: 'Is this what I would have made?',
    a: 'No. These figures describe the signals. Your own fills, timing, position size and costs differ, and past results do not indicate future results.',
  },
];

async function loadResults(): Promise<PublicPerformanceResponse | null> {
  const origin = process.env.API_ORIGIN ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${origin}/api/v1/public/performance`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? ((await res.json()) as PublicPerformanceResponse) : null;
  } catch {
    return null;
  }
}

/**
 * About the service, how a signal works, and, only when the API's compliance gate is open (a deployment flag and a
 * current documented approval), the full interactive record. Otherwise no figure of any kind is shown. Visitors who
 * are signed in, or who came from the app (`?from=app`), are not offered sign-in or sign-up.
 */
export default async function AboutPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const [info, results, visitor] = await Promise.all([getPublicInfo(), loadResults(), visitorOf(query.from)]);
  const about = info.aboutBody || info.serviceDescription;
  const whatsapp = whatsappDigits(info.supportWhatsapp);
  const faq = results ? [...FAQ_RECORD, ...FAQ_GENERAL] : FAQ_GENERAL;

  return (
    <div className="flex min-h-dvh flex-col">
      <PublicHeader name={info.serviceName} signupOpen={info.signupOpen} visitor={visitor} />
      <main className="flex-1">
        <section className="relative overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                'radial-gradient(45% 60% at 10% 0%, var(--gold-soft), transparent 70%), radial-gradient(40% 55% at 95% 20%, var(--neutral-soft), transparent 70%)',
            }}
          />
          <div className="relative mx-auto grid w-full max-w-6xl gap-10 px-4 pb-12 pt-8 sm:px-6 sm:pt-14 lg:grid-cols-[1.1fr_1fr] lg:items-center lg:gap-14 lg:pb-16">
            <div>
              <p className="text-sm font-medium text-muted">About us</p>
              <h1 className="mt-2 text-[34px] font-semibold leading-[1.08] tracking-tight sm:text-[46px]">
                {info.serviceName}: clear signals, and an honest record of how they turned out.
              </h1>
              {about && (
                <p className="mt-5 max-w-xl whitespace-pre-line text-[17px] leading-relaxed text-muted">{about}</p>
              )}
              <ul className="mt-6 flex flex-wrap gap-2 text-[13px] text-muted">
                {['Wins and losses published', 'Nothing quietly edited', 'Signals only, never your money'].map((t) => (
                  <li
                    key={t}
                    className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1"
                  >
                    <CircleCheck className="size-3.5 text-gold" aria-hidden />
                    {t}
                  </li>
                ))}
              </ul>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
                <AccountCta
                  visitor={visitor}
                  signupOpen={info.signupOpen}
                  whatsapp={whatsapp}
                  withLogIn={false}
                  fullWidth
                />
                <a
                  href={results ? '#performance' : '#lifecycle'}
                  className={buttonClass(visitor === 'app' ? 'primary' : 'secondary', 'lg', 'w-full sm:w-auto')}
                >
                  {results ? 'See the track record' : 'How a signal works'}
                </a>
              </div>
            </div>
            {results && <RecordSnapshot data={results} />}
          </div>
        </section>

        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
          <nav aria-label="On this page" className="-mx-4 overflow-x-auto px-4 pb-4 sm:mx-0 sm:px-0">
            <ul className="flex gap-2 text-[13px]">
              {[
                ...(results
                  ? [
                      { href: '#performance', label: 'Track record' },
                      { href: '#scoring', label: 'How we keep score' },
                    ]
                  : []),
                { href: '#lifecycle', label: 'How a signal works' },
                { href: '#faq', label: 'Questions' },
                { href: '#risk', label: 'Risk' },
              ].map((l) => (
                <li key={l.href} className="shrink-0">
                  <a
                    href={l.href}
                    className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-3.5 font-medium text-muted transition-colors hover:border-line-strong hover:text-text sm:min-h-9"
                  >
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {results && <LatestResults records={results.records} />}

          <section
            id="performance"
            aria-labelledby="performance-title"
            className="scroll-mt-20 border-t border-line py-10"
          >
            <h2 id="performance-title" className="text-2xl font-semibold tracking-tight sm:text-[28px]">
              The track record
            </h2>
            {results ? (
              <>
                <p className="mt-2 max-w-3xl text-[15px] leading-relaxed text-muted">
                  Every signal published, measured from its entry. Each trade appears here by itself when it finishes,
                  whatever the outcome.
                </p>
                <ul className="mt-3 grid max-w-3xl gap-1.5 text-sm leading-relaxed text-muted">
                  {[
                    'Signals cancelled or expired before entry are listed but not measured.',
                    'Signals the desk withdrew, such as a test published by mistake, are neither listed nor counted.',
                    'These figures describe the signals, not any subscriber’s returns: fills, timing, position size and costs differ from person to person.',
                    'Past results do not indicate future results.',
                  ].map((t) => (
                    <li key={t} className="flex gap-2">
                      <span className="mt-2 size-1.5 shrink-0 rounded-full bg-line-strong" aria-hidden />
                      {t}
                    </li>
                  ))}
                </ul>
                <div className="mt-6">
                  <PerformanceTabs initial={results} initialFilters={parseFilters(query)} />
                </div>
              </>
            ) : (
              <p className="mt-2 text-sm text-muted">Results are not published yet.</p>
            )}
          </section>

          {results && (
            <section aria-labelledby="scoring" className="scroll-mt-20 border-t border-line py-10">
              <h2 id="scoring" className="scroll-mt-20 text-xl font-semibold tracking-tight">
                How we keep score
              </h2>
              <ul className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {SCORING.map(({ icon: Icon, title, body }) => (
                  <li key={title} className="rounded-xl border border-line bg-surface p-4">
                    <span className="grid size-8 place-items-center rounded-lg bg-gold-soft text-gold">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <h3 className="mt-3 font-semibold">{title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{body}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section id="lifecycle" aria-labelledby="lifecycle-title" className="scroll-mt-20 border-t border-line py-10">
            <h2 id="lifecycle-title" className="text-xl font-semibold tracking-tight">
              How a signal works
            </h2>
            <ol className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {LIFECYCLE.map(({ icon: Icon, title, body }, i) => (
                <li key={title} className="rounded-xl border border-line bg-surface p-4">
                  <div className="flex items-center gap-2">
                    <span className="grid size-8 place-items-center rounded-lg bg-neutral-soft text-muted">
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="num text-xs text-subtle">Step {i + 1}</span>
                  </div>
                  <h3 className="mt-3 font-semibold">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{body}</p>
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="principles" className="border-t border-line py-10">
            <h2 id="principles" className="text-xl font-semibold tracking-tight">
              What we hold ourselves to
            </h2>
            <ul className="mt-5 grid gap-x-10 gap-y-6 sm:grid-cols-3">
              {PRINCIPLES.map(({ icon: Icon, title, body }) => (
                <li key={title} className="flex gap-3">
                  <Icon className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
                  <div>
                    <h3 className="font-semibold">{title}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-muted">{body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="faq" className="scroll-mt-20 border-t border-line py-10">
            <h2 id="faq" className="scroll-mt-20 text-xl font-semibold tracking-tight">
              Questions people ask
            </h2>
            <div className="mt-5 divide-y divide-line rounded-xl border border-line bg-surface">
              {faq.map(({ q, a }) => (
                <details key={q} className="group px-4 sm:px-5">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-4 font-medium [&::-webkit-details-marker]:hidden">
                    {q}
                    <ChevronDown
                      className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
                      aria-hidden
                    />
                  </summary>
                  <p className="-mt-1 max-w-3xl pb-4 text-sm leading-relaxed text-muted">{a}</p>
                </details>
              ))}
            </div>
          </section>

          <section
            aria-labelledby="risk"
            className="mb-10 scroll-mt-20 rounded-xl border border-line bg-surface p-5 sm:p-6"
          >
            <h2 id="risk" className="flex scroll-mt-20 items-center gap-2 font-semibold">
              <ShieldAlert className="size-5 text-update" aria-hidden /> Risk
            </h2>
            <p className="mt-2 max-w-3xl whitespace-pre-line text-sm leading-relaxed text-muted">
              {results?.disclosures.riskDisclosure ||
                info.riskDisclosure ||
                'Trading involves substantial risk of loss. Nothing here is a promise of accuracy, profit or safety.'}
            </p>
            <Link
              href="/disclosures"
              className="mt-3 inline-block text-sm underline underline-offset-2 hover:text-text"
            >
              Read the full disclosure
            </Link>
          </section>
          {visitor === 'guest' && (
            <section className="pb-10" aria-label="Join">
              <div className="flex flex-col items-start justify-between gap-5 rounded-2xl border border-line bg-raised p-6 sm:flex-row sm:items-center sm:p-8">
                <div>
                  <h2 className="text-xl font-semibold tracking-tight">See the next signal as it is published</h2>
                  <p className="mt-1 max-w-xl text-muted">
                    {info.signupOpen
                      ? 'Create your account in a minute. You choose a subscription with our team afterwards.'
                      : 'New sign-ups are paused. Message our team to join.'}
                  </p>
                </div>
                <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                  <AccountCta visitor={visitor} signupOpen={info.signupOpen} whatsapp={whatsapp} fullWidth />
                </div>
              </div>
            </section>
          )}
        </div>
      </main>
      <PublicFooter
        legalEntityName={info.legalEntityName}
        supportContact={info.supportContact}
        regulatoryStatement={results?.disclosures.regulatoryStatement || info.regulatoryStatement}
        results={info.publicResultsAvailable}
        android={info.androidApp !== null}
        visitor={visitor}
      />
    </div>
  );
}
