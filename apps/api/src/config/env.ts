import { createPrivateKey, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

for (const candidate of ['.env', '../../.env']) {
  const path = resolve(process.cwd(), candidate);
  if (existsSync(path)) {
    process.loadEnvFile(path);
    break;
  }
}

const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true');

const list = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

/** Docker Compose passes an unset optional value as an empty string. */
const blankAsUnset = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z.string().min(1),
    PORT: z.coerce.number().int().default(4000),
    /** Browser origins allowed to make state-changing requests and open WebSockets. */
    APP_ORIGINS: list('http://localhost:3000'),
    /** Reverse proxies in front of the API, so the client IP is read correctly. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
    /** Base64, 32 bytes. Encrypts MFA secrets at rest. */
    APP_ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'APP_ENCRYPTION_KEY must be 32 bytes, base64 encoded'),
    PUSH_TRANSPORT: z.enum(['webpush', 'log', 'disabled']).default('disabled'),
    VAPID_PUBLIC_KEY: z.string().optional(),
    VAPID_PRIVATE_KEY: z.string().optional(),
    VAPID_SUBJECT: z.string().optional(),
    /** Hosts a subscriber's device may name as its push endpoint. Blocks SSRF through the push worker. */
    PUSH_ENDPOINT_ALLOWLIST: list(
      'fcm.googleapis.com,updates.push.services.mozilla.com,*.push.services.mozilla.com,web.push.apple.com,*.push.apple.com,*.notify.windows.com',
    ),
    /** Native push through Expo's service. Tokens are per device and need no key on this server. */
    EXPO_PUSH_ENABLED: flag(true),
    EXPO_PUSH_API_URL: z.string().default('https://exp.host/--/api/v2/push'),
    /** Optional. Required only if "enhanced push security" is turned on for the Expo project. */
    EXPO_ACCESS_TOKEN: z.string().optional(),
    /** Expo advises waiting about 15 minutes before asking what happened to a message. */
    EXPO_RECEIPT_DELAY_SECONDS: z.coerce.number().int().min(0).default(900),
    EXPO_RECEIPT_POLL_SECONDS: z.coerce.number().int().min(1).default(60),
    /** Second key for the public performance gate. Useless without a current approval record. */
    PUBLIC_PERFORMANCE_ENABLED: flag(false),
    RUN_WORKER_IN_API: flag(false),
    /** Per client IP, per API instance. A first line of defence; the reverse proxy should also limit. */
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),
    /** Screenshots per trade, and the largest file accepted before it is re-encoded. */
    ATTACHMENT_MAX_COUNT: z.coerce.number().int().min(1).max(20).default(6),
    ATTACHMENT_MAX_MB: z.coerce.number().int().min(1).max(40).default(12),
    /** Feedback a member may send per day, so a stuck button or a script cannot flood the inbox. */
    FEEDBACK_PER_DAY: z.coerce.number().int().min(1).max(100).default(10),
    WORKER_POLL_MS: z.coerce.number().int().min(50).default(2000),
    /** How long a crashed worker's claim blocks a job. Must comfortably exceed a push timeout (10 s). */
    WORKER_LOCK_TIMEOUT_SECONDS: z.coerce.number().int().min(1).default(60),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).default(30),
    ADMIN_SESSION_TTL_HOURS: z.coerce.number().int().min(1).default(12),
    ADMIN_IDLE_MINUTES: z.coerce.number().int().min(5).default(120),
    INSTANCE_ID: z.string().default(() => randomUUID().slice(0, 8)),
    /**
     * smtp: real delivery. file: each message is written to EMAIL_FILE_DIR, for development and tests only.
     * disabled: nothing can be sent, and sign-up says so instead of pretending.
     */
    EMAIL_TRANSPORT: z.enum(['smtp', 'file', 'disabled']).default('disabled'),
    EMAIL_FROM: z.string().optional(),
    EMAIL_FILE_DIR: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    /** true: TLS from the start (port 465). false: STARTTLS, which is then required. */
    SMTP_SECURE: flag(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    /** Email-code requests one client address may start per hour. Checking codes allows three times as many. */
    EMAIL_CODE_IP_LIMIT_PER_HOUR: z.coerce.number().int().min(1).default(20),
    /** Folder of published over-the-air app updates (see AppUpdatesService). Unset: the app is told there are none. */
    APP_UPDATES_DIR: blankAsUnset,
    /**
     * Base64 of the PEM private key that signs app updates. Its certificate is built into the app
     * (apps/mobile/code-signing), so the app refuses anything this key did not sign. Never commit it.
     */
    APP_UPDATES_SIGNING_KEY: blankAsUnset,
    /** Folder of Android APKs the website offers for download (see AppDownloadsService). Unset: none is offered. */
    APP_DOWNLOADS_DIR: blankAsUnset,
  })
  .superRefine((env, ctx) => {
    if (env.PUSH_TRANSPORT === 'webpush' && (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT)) {
      ctx.addIssue({
        code: 'custom',
        message: 'PUSH_TRANSPORT=webpush requires VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT',
      });
    }
    if (env.EMAIL_TRANSPORT === 'smtp' && (!env.SMTP_HOST || !env.EMAIL_FROM)) {
      ctx.addIssue({ code: 'custom', message: 'EMAIL_TRANSPORT=smtp requires SMTP_HOST and EMAIL_FROM' });
    }
    if (env.EMAIL_TRANSPORT === 'file' && !env.EMAIL_FILE_DIR) {
      ctx.addIssue({ code: 'custom', message: 'EMAIL_TRANSPORT=file requires EMAIL_FILE_DIR' });
    }
    if (env.NODE_ENV === 'production' && env.EMAIL_TRANSPORT === 'file') {
      ctx.addIssue({
        code: 'custom',
        message: 'EMAIL_TRANSPORT=file writes codes to disk and is refused in production',
      });
    }
    if (env.APP_UPDATES_DIR && !env.APP_UPDATES_SIGNING_KEY) {
      ctx.addIssue({
        code: 'custom',
        message: 'APP_UPDATES_DIR requires APP_UPDATES_SIGNING_KEY: the app accepts only signed updates',
      });
    }
    if (env.APP_UPDATES_SIGNING_KEY) {
      try {
        const key = createPrivateKey(Buffer.from(env.APP_UPDATES_SIGNING_KEY, 'base64'));
        if (key.asymmetricKeyType !== 'rsa') throw new Error('not RSA');
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'APP_UPDATES_SIGNING_KEY must be a base64-encoded PEM RSA private key',
        });
      }
    }
    if (env.NODE_ENV === 'production' && env.APP_ORIGINS.some((o) => !o.startsWith('https://'))) {
      ctx.addIssue({ code: 'custom', message: 'In production every APP_ORIGINS entry must use https://' });
    }
  });

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || 'env'}: ${i.message}`);
  console.error(`Invalid environment configuration:\n${lines.join('\n')}`);
  process.exit(1);
}

export const env = parsed.data;
export const isProduction = env.NODE_ENV === 'production';
