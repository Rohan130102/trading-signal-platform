'use client';

import { ACTIONS, type ChallengeResponse, OTP_LENGTH } from '@signaldesk/domain';
import { type FormEvent, useState } from 'react';
import { CodeInput, ResendButton } from '@/components/auth/parts';
import { Button, Field, FormError } from '@/components/ui';
import { api } from '@/lib/api';

/** Shared by sign-up and recovery: the code, a resend with its wait, and server errors as they are. */
export function CodeStep({
  challenge,
  resendPath,
  verifyPath,
  onVerified,
  onChallenge,
}: {
  challenge: ChallengeResponse;
  resendPath: string;
  verifyPath: string;
  onVerified: (result: unknown) => void;
  onChallenge: (challenge: ChallengeResponse) => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);
  const verify = async (value: string) => {
    if (value.length !== OTP_LENGTH) {
      setError(new Error(`Enter the ${OTP_LENGTH}-digit code.`));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onVerified(await api.post(verifyPath, { challengeId: challenge.challengeId, code: value }));
    } catch (e) {
      setError(e);
      setCode('');
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void verify(code);
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <Field label="Verification code" hint="It checks itself once all six digits are in.">
        {(control) => (
          <CodeInput
            {...control}
            autoFocus
            value={code}
            readOnly={busy}
            aria-busy={busy}
            onChange={(e) => {
              const value = e.target.value;
              setCode(value);
              // A pasted or suggested code goes straight to checking; a wrong one clears and says so.
              if (value.length === OTP_LENGTH && !busy) void verify(value);
            }}
          />
        )}
      </Field>
      <FormError error={error} />
      <Button type="submit" variant="primary" size="lg" loading={busy} className="w-full">
        {ACTIONS.verifyEmail}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] text-muted">
        <span>The code expires in 5 minutes.</span>
        <ResendButton
          key={challenge.resendAvailableAt}
          onResend={async () => {
            setError(null);
            setResent(false);
            try {
              onChallenge(await api.post<ChallengeResponse>(resendPath, { challengeId: challenge.challengeId }));
              setCode('');
              setResent(true);
            } catch (e) {
              setError(e);
            }
          }}
        />
      </div>
      <p role="status" className="-mt-2 text-[13px] text-success empty:hidden">
        {resent ? 'Sent again. Only the newest code works.' : ''}
      </p>
    </form>
  );
}
