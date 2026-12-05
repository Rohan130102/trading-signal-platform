import { z } from 'zod';
import { idempotencyKeySchema } from './contracts.js';

/**
 * Private feedback from a member to the desk. Only administrators read it; it is never shown to other
 * members. Tied to the signed-in account, so nobody can send it in someone else's name.
 */

export const FEEDBACK_CATEGORIES = [
  'GENERAL',
  'FEATURE_REQUEST',
  'BUG',
  'SIGNALS',
  'NOTIFICATIONS',
  'DESIGN',
  'OTHER',
] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  GENERAL: 'General Feedback',
  FEATURE_REQUEST: 'Feature Request',
  BUG: 'Report a Bug',
  SIGNALS: 'Trading Signal Experience',
  NOTIFICATIONS: 'Notification Issue',
  DESIGN: 'UI/UX Improvement',
  OTHER: 'Other',
};

export const FEEDBACK_STATUSES = ['NEW', 'REVIEWED', 'RESOLVED'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  NEW: 'New',
  REVIEWED: 'Reviewed',
  RESOLVED: 'Resolved',
};

export const FEEDBACK_MESSAGE_MIN = 5;
export const FEEDBACK_MESSAGE_MAX = 2000;

export const submitFeedbackSchema = z.strictObject({
  category: z.enum(FEEDBACK_CATEGORIES, { error: 'Choose what this is about' }),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  message: z
    .string()
    .trim()
    .min(FEEDBACK_MESSAGE_MIN, 'Tell us a little more')
    .max(FEEDBACK_MESSAGE_MAX, `Keep it under ${FEEDBACK_MESSAGE_MAX} characters`),
  /** One per attempt: a retry after a lost connection does not send it twice. */
  idempotencyKey: idempotencyKeySchema,
  /** The app and version it came from, to help reproduce problems. No device identifiers. */
  appVersion: z.string().trim().max(60).optional(),
  platform: z.enum(['web', 'ios', 'android']).optional(),
});
export type SubmitFeedbackInput = z.infer<typeof submitFeedbackSchema>;

export const feedbackStatusSchema = z.strictObject({ status: z.enum(FEEDBACK_STATUSES) });

export const feedbackListQuery = z.object({
  status: z.enum(FEEDBACK_STATUSES).optional(),
  category: z.enum(FEEDBACK_CATEGORIES).optional(),
  q: z.string().trim().max(120).optional(),
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** What the member sees about their own feedback. */
export interface MyFeedbackItem {
  id: string;
  category: FeedbackCategory;
  rating: number | null;
  message: string;
  status: FeedbackStatus;
  hasScreenshot: boolean;
  createdAt: string;
}

export interface FeedbackSubmitted {
  id: string;
  replayed: boolean;
}

/** What administrators see. */
export interface FeedbackRow {
  id: string;
  category: FeedbackCategory;
  rating: number | null;
  message: string;
  status: FeedbackStatus;
  createdAt: string;
  updatedAt: string;
  appVersion: string | null;
  platform: string | null;
  screenshot: { url: string; thumbUrl: string; width: number; height: number } | null;
  member: {
    id: string;
    name: string;
    loginId: string;
    email: string | null;
    phone: string | null;
  };
}

export interface FeedbackPage {
  items: FeedbackRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Feedback still marked New, for the badge. */
  newCount: number;
}
