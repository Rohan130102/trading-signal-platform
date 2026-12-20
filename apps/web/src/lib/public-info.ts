import type { PublicInfo } from '@signaldesk/domain';

export type { PublicInfo };

const FALLBACK: PublicInfo = {
  serviceName: 'SignalEx',
  serviceDescription: '',
  legalEntityName: '',
  regulatoryStatement: '',
  riskDisclosure: '',
  privacyNotice: '',
  supportContact: '',
  supportWhatsapp: '',
  supportEmail: '',
  publicResultsAvailable: false,
  aboutBody: '',
  dataResetAt: null,
  // Unknown while the API is unreachable: the form is shown, and the server's answer explains any problem.
  signupOpen: true,
  signupAvailable: true,
  androidApp: null,
};

/** A server-side read, so public pages still render if the API is briefly unavailable. */
export async function getPublicInfo(): Promise<PublicInfo> {
  const origin = process.env.API_ORIGIN ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${origin}/api/v1/public/info`, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    return res.ok ? ((await res.json()) as PublicInfo) : FALLBACK;
  } catch {
    return FALLBACK;
  }
}
