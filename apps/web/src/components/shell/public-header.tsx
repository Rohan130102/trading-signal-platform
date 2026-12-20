import Link from 'next/link';
import { FooterAccount, HeaderAccount, type Visitor } from '@/components/shell/account-actions';
import { Logo } from '@/components/ui';

/**
 * Log In, and Create Account while sign-up is open. The one name for signing up, everywhere. Someone already signed
 * in sees the way back to their signals instead, and someone who came from the phone app sees neither.
 */
export function PublicHeader({
  name,
  signupOpen = true,
  visitor = 'guest',
}: {
  name: string;
  signupOpen?: boolean;
  visitor?: Visitor;
}) {
  return (
    <header className="sticky top-0 z-20 border-b border-transparent bg-bg/80 backdrop-blur supports-[backdrop-filter]:bg-bg/70">
      <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <Link href="/" className="flex min-w-0 items-center gap-2.5 rounded font-semibold">
          <Logo className="size-7 shrink-0" />
          <span className="truncate">{name}</span>
        </Link>
        <nav aria-label="Site" className="flex items-center gap-1 sm:gap-2">
          <Link
            href="/about"
            className="hidden rounded-lg px-3 py-2 text-sm font-medium text-muted hover:text-text sm:inline-block"
          >
            About us
          </Link>
          <HeaderAccount visitor={visitor} signupOpen={signupOpen} />
        </nav>
      </div>
    </header>
  );
}

export function PublicFooter({
  name,
  legalEntityName,
  supportContact,
  regulatoryStatement,
  results,
  android,
  visitor = 'guest',
}: {
  name?: string;
  legalEntityName?: string;
  supportContact?: string;
  regulatoryStatement?: string;
  results?: boolean;
  /** The server has an APK to offer. Never shown inside the phone app. */
  android?: boolean;
  visitor?: Visitor;
}) {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto w-full max-w-6xl px-4 py-8 text-[13px] text-muted sm:px-6">
        {regulatoryStatement && <p className="mb-4 max-w-3xl whitespace-pre-line">{regulatoryStatement}</p>}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href="/about" className="hover:text-text">
            About us
          </Link>
          {results && (
            <Link href="/about#performance" className="hover:text-text">
              Performance
            </Link>
          )}
          <Link href="/disclosures" className="hover:text-text">
            Risk disclosure and privacy
          </Link>
          {android && visitor !== 'app' && (
            <Link href="/download" className="hover:text-text">
              Android app
            </Link>
          )}
          <FooterAccount visitor={visitor} />
          {supportContact && <span>Contact: {supportContact}</span>}
        </div>
        <p className="mt-4 text-subtle">
          © {new Date().getFullYear()} {legalEntityName || name || 'SignalEx'}. Signals only: we never place trades for
          you.
        </p>
      </div>
    </footer>
  );
}
