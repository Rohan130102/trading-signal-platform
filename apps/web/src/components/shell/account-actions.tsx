'use client';

import { ACTIONS, type MeResponse } from '@signaldesk/domain';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { buttonClass } from '@/components/styles';
import { nextStepPath, useMe } from '@/lib/session';

/**
 * Who is looking at a public page, as far as the server can tell before rendering:
 * - `guest`: no session cookie, so the sign-in options are shown;
 * - `returning`: a session cookie was sent; `/auth/me` decides whether it is still a session;
 * - `app`: opened from the phone app (`?from=app`), where the person is already signed in.
 */
export type Visitor = 'guest' | 'returning' | 'app';

type Account =
  | { kind: 'guest' }
  | { kind: 'checking' }
  | { kind: 'app' }
  | { kind: 'member'; href: string; label: string; short: string };

function memberLink(me: MeResponse) {
  const href = nextStepPath(me);
  if (me.next) return { href, label: 'Finish signing in', short: 'Finish signing in' };
  return me.role === 'ADMIN'
    ? { href, label: 'Open the dashboard', short: 'Dashboard' }
    : { href, label: 'Go to my signals', short: 'My signals' };
}

/** Signed-in visitors are never offered sign-in or sign-up. An expired session falls back to the guest view. */
export function useAccount(visitor: Visitor): Account {
  const me = useMe({ enabled: visitor === 'returning' });
  if (visitor === 'app') return { kind: 'app' };
  if (visitor === 'guest') return { kind: 'guest' };
  if (me.data) return { kind: 'member', ...memberLink(me.data) };
  if (me.isError) return { kind: 'guest' };
  return { kind: 'checking' };
}

/** The header's account area: Log In and Create Account, or one way back in for someone signed in. */
export function HeaderAccount({ visitor, signupOpen }: { visitor: Visitor; signupOpen: boolean }) {
  const account = useAccount(visitor);
  if (account.kind === 'app') return null;
  // Holds the space while the session is checked, so nothing flashes or moves.
  if (account.kind === 'checking') return <span aria-hidden className="inline-block h-9 w-28 max-md:h-11" />;
  if (account.kind === 'member') {
    return (
      <Link href={account.href} className={buttonClass('primary', 'sm')} data-testid="header-member-link">
        {account.short}
      </Link>
    );
  }
  return (
    <>
      <Link href="/login" className={buttonClass('ghost', 'sm')}>
        {ACTIONS.logIn}
      </Link>
      {signupOpen && (
        <Link href="/signup" className={buttonClass('primary', 'sm')}>
          {ACTIONS.createAccount}
        </Link>
      )}
    </>
  );
}

export function FooterAccount({ visitor }: { visitor: Visitor }) {
  const account = useAccount(visitor);
  if (account.kind === 'guest') {
    return (
      <Link href="/login" className="hover:text-text">
        {ACTIONS.logIn}
      </Link>
    );
  }
  if (account.kind === 'member') {
    return (
      <Link href={account.href} className="hover:text-text">
        {account.short}
      </Link>
    );
  }
  return null;
}

/**
 * The main call to action on a public page. Guests: Create Account while sign-up is open, otherwise WhatsApp, and
 * Log In. Signed in: the way back to their signals. From the app: nothing, they are already where they need to be.
 */
export function AccountCta({
  visitor,
  signupOpen,
  whatsapp,
  withLogIn = true,
  fullWidth = false,
}: {
  visitor: Visitor;
  signupOpen: boolean;
  /** Digits only, for wa.me. */
  whatsapp?: string | null;
  withLogIn?: boolean;
  fullWidth?: boolean;
}) {
  const account = useAccount(visitor);
  const width = fullWidth ? 'w-full sm:w-auto' : undefined;
  if (account.kind === 'app') return null;
  if (account.kind === 'checking') return <span aria-hidden className="inline-block h-12 w-44" />;
  if (account.kind === 'member') {
    return (
      <Link href={account.href} className={buttonClass('primary', 'lg', width)} data-testid="cta-member-link">
        {account.label}
        <ArrowRight className="size-4" aria-hidden />
      </Link>
    );
  }
  const primary = signupOpen
    ? { href: '/signup', label: ACTIONS.createAccount }
    : whatsapp
      ? { href: `https://wa.me/${whatsapp}`, label: 'Message us on WhatsApp' }
      : null;
  return (
    <>
      {primary && (
        <Link href={primary.href} className={buttonClass('primary', 'lg', width)}>
          {primary.label}
          <ArrowRight className="size-4" aria-hidden />
        </Link>
      )}
      {(withLogIn || !primary) && (
        <Link href="/login" className={buttonClass(primary ? 'secondary' : 'primary', 'lg', width)}>
          {ACTIONS.logIn}
        </Link>
      )}
    </>
  );
}
