import { cookies } from 'next/headers';
import type { Visitor } from '@/components/shell/account-actions';

/** The same names the proxy checks. Only a hint: `/auth/me` decides whether the session is real. */
const SESSION_COOKIES = ['sd_session', '__Host-sd_session'];

/** Server side: who is probably looking, so a signed-in visitor never sees sign-in buttons flash first. */
export async function visitorOf(from?: string | string[]): Promise<Visitor> {
  if (from === 'app') return 'app';
  const jar = await cookies();
  return SESSION_COOKIES.some((name) => jar.has(name)) ? 'returning' : 'guest';
}
