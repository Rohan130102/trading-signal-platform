-- SignalEx round: trade types, trailing instructions, trade screenshots and private member feedback.
-- Additive only. No existing row is deleted, and no recorded event is changed. Trades published before
-- this have no trade type (NULL) and are never given one automatically. The reverse script is
-- prisma/rollback/20261205000000_signalex.down.sql.

CREATE TYPE "TradeType" AS ENUM ('SCALPING', 'INTRADAY', 'SWING');
CREATE TYPE "FeedbackCategory" AS ENUM ('GENERAL', 'FEATURE_REQUEST', 'BUG', 'SIGNALS', 'NOTIFICATIONS', 'DESIGN', 'OTHER');
CREATE TYPE "FeedbackStatus" AS ENUM ('NEW', 'REVIEWED', 'RESOLVED');

-- An instruction in words about trailing the stop-loss. It changes no price.
ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'TRAIL_INSTRUCTION';

ALTER TABLE "trades" ADD COLUMN "trade_type" "TradeType";
CREATE INDEX "trades_trade_type_published_at_idx" ON "trades"("trade_type", "published_at" DESC);

-- Screenshots on trades. Images live here, re-encoded by the server, never in the trade row.
CREATE TABLE "trade_attachments" (
    "id" UUID NOT NULL,
    "trade_id" UUID NOT NULL,
    "caption" TEXT,
    "mime_type" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "image" BYTEA,
    "thumb" BYTEA,
    "thumb_width" INTEGER NOT NULL,
    "thumb_height" INTEGER NOT NULL,
    "original_bytes" INTEGER NOT NULL,
    "original_type" TEXT NOT NULL,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "removed_at" TIMESTAMPTZ(3),
    "removed_by_id" UUID,

    CONSTRAINT "trade_attachments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "trade_attachments_caption_length" CHECK ("caption" IS NULL OR char_length("caption") <= 200),
    CONSTRAINT "trade_attachments_sizes" CHECK ("width" > 0 AND "height" > 0 AND "bytes" > 0 AND "thumb_width" > 0 AND "thumb_height" > 0),
    -- A shown screenshot has its image; a removed one keeps only its record.
    CONSTRAINT "trade_attachments_image_presence" CHECK (
      ("removed_at" IS NULL AND "image" IS NOT NULL AND "thumb" IS NOT NULL)
      OR ("removed_at" IS NOT NULL AND "removed_by_id" IS NOT NULL)
    )
);
CREATE INDEX "trade_attachments_trade_id_created_at_idx" ON "trade_attachments"("trade_id", "created_at");
ALTER TABLE "trade_attachments" ADD CONSTRAINT "trade_attachments_trade_id_fkey" FOREIGN KEY ("trade_id") REFERENCES "trades"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trade_attachments" ADD CONSTRAINT "trade_attachments_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "trade_attachments" ADD CONSTRAINT "trade_attachments_removed_by_id_fkey" FOREIGN KEY ("removed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Private feedback from members.
CREATE TABLE "feedback" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "category" "FeedbackCategory" NOT NULL,
    "rating" INTEGER,
    "message" TEXT NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'NEW',
    "app_version" TEXT,
    "platform" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "status_at" TIMESTAMPTZ(3),

    CONSTRAINT "feedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "feedback_rating_range" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5),
    CONSTRAINT "feedback_message_length" CHECK (char_length("message") BETWEEN 1 AND 2000)
);
CREATE UNIQUE INDEX "feedback_idempotency_key_key" ON "feedback"("idempotency_key");
CREATE INDEX "feedback_status_created_at_idx" ON "feedback"("status", "created_at" DESC);
CREATE INDEX "feedback_category_created_at_idx" ON "feedback"("category", "created_at" DESC);
CREATE INDEX "feedback_user_id_created_at_idx" ON "feedback"("user_id", "created_at" DESC);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "feedback_screenshots" (
    "feedback_id" UUID NOT NULL,
    "mime_type" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "image" BYTEA NOT NULL,
    "thumb" BYTEA NOT NULL,
    "thumb_width" INTEGER NOT NULL,
    "thumb_height" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_screenshots_pkey" PRIMARY KEY ("feedback_id")
);
ALTER TABLE "feedback_screenshots" ADD CONSTRAINT "feedback_screenshots_feedback_id_fkey" FOREIGN KEY ("feedback_id") REFERENCES "feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The new name. Only where the old default is still in place: a name someone chose is left alone.
ALTER TABLE "app_settings" ALTER COLUMN "service_name" SET DEFAULT 'SignalEx';
UPDATE app_settings SET service_name = 'SignalEx' WHERE service_name = 'SignalDesk';
UPDATE app_settings SET email_from_name = 'SignalEx' WHERE email_from_name = 'SignalDesk';

-- Shorter alert wording ("SL: ₹80 → ₹110"). Only templates still word for word the old defaults change;
-- any template an administrator edited keeps its wording. Already-sent alerts are never rewritten.
UPDATE signal_templates SET title = E'BUY {{instrument}}', body = E'Entry: {{entry}} | SL: {{stop}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\n{{comment}}', updated_at = now()
  WHERE kind = 'BUY_STANDARD' AND title = E'New signal: BUY {{instrument}}' AND body = E'Entry: {{entry}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\nStop-loss: {{stop}}\n{{comment}}';
UPDATE signal_templates SET title = E'SELL {{instrument}}', body = E'Entry: {{entry}} | SL: {{stop}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\n{{comment}}', updated_at = now()
  WHERE kind = 'SELL_STANDARD' AND title = E'New signal: SELL {{instrument}}' AND body = E'Entry: {{entry}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\nStop-loss: {{stop}}\n{{comment}}';
UPDATE signal_templates SET title = E'Priority: {{direction}} {{instrument}}', body = E'Entry: {{entry}} | SL: {{stop}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\n{{comment}}', updated_at = now()
  WHERE kind = 'PRIORITY_SIGNAL' AND title = E'Priority signal: {{direction}} {{instrument}}' AND body = E'Entry: {{entry}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\nStop-loss: {{stop}}\n{{comment}}';
UPDATE signal_templates SET title = E'Entry Activated', body = E'{{direction}} {{instrument}}\nEntry: {{entry}} | SL: {{stop}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\n{{comment}}', updated_at = now()
  WHERE kind = 'ENTRY_ACTIVATED' AND title = E'Trade active: {{direction}} {{instrument}}' AND body = E'Entry: {{entry}}\nTarget 1: {{target1}}\nTarget 2: {{target2}}\nTarget 3: {{target3}}\nStop-loss: {{stop}}\n{{comment}}';
UPDATE signal_templates SET title = E'Target {{targetIndex}} Hit', body = E'{{direction}} {{instrument}}\nTarget {{targetIndex}}: {{targetPrice}} | SL: {{stop}}\n{{comment}}', updated_at = now()
  WHERE kind = 'TARGET_HIT' AND title = E'Target {{targetIndex}} reached: {{direction}} {{instrument}}' AND body = E'Target {{targetIndex}} at {{targetPrice}} on trade {{ref}}.\nStop-loss: {{stop}}\n{{comment}}';
UPDATE signal_templates SET title = E'SL Updated', body = E'{{direction}} {{instrument}}\nSL: {{previousStop}} → {{stop}}\n{{comment}}', updated_at = now()
  WHERE kind = 'STOP_MOVED' AND title = E'Move stop-loss to {{stop}}: {{direction}} {{instrument}}' AND body = E'Stop-loss on trade {{ref}} moved from {{previousStop}} to {{stop}}.\n{{comment}}';
UPDATE signal_templates SET title = E'SL Trailed', body = E'{{direction}} {{instrument}}\nSL: {{previousStop}} → {{stop}} ({{trail}})\n{{comment}}', updated_at = now()
  WHERE kind = 'STOP_TRAILED' AND title = E'Trail stop-loss to {{stop}}: {{direction}} {{instrument}}' AND body = E'Stop-loss on trade {{ref}} trailed from {{previousStop}} to {{stop}} ({{trail}}).\n{{comment}}';
UPDATE signal_templates SET title = E'SL Trailed', body = E'{{direction}} {{instrument}}\nSL: {{previousStop}} → {{stop}}\n{{comment}}', updated_at = now()
  WHERE kind = 'STOP_TRAILED_GENERAL' AND title = E'Trail stop-loss to {{stop}}: {{direction}} {{instrument}}' AND body = E'Trail the stop-loss on trade {{ref}} to {{stop}}.\n{{comment}}';

-- The ready-made wording for trailing instructions, editable like the others.
INSERT INTO signal_templates (id, kind, name, tone, title, body, is_default, active, favorite, created_at, updated_at)
  SELECT gen_random_uuid(), 'TRAIL_INSTRUCTION', 'Trailing instruction', 'UPDATE', E'Trailing Instruction', E'{{direction}} {{instrument}}\n{{message}}', true, true, false, now(), now()
  WHERE NOT EXISTS (SELECT 1 FROM signal_templates WHERE kind = 'TRAIL_INSTRUCTION');
