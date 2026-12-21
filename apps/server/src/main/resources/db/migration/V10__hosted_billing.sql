-- Hosted-only billing and entitlement state. Self-hosted deployments never write these tables.
-- Dodo Payments is the web merchant of record; Apple/Google store purchases arrive through RevenueCat webhooks.
CREATE TABLE billing_accounts (
    user_id                  UUID PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    provider                 VARCHAR(16)  NOT NULL CHECK (provider IN ('DODO', 'APPLE', 'GOOGLE')),
    provider_customer_id     VARCHAR(128),
    provider_subscription_id VARCHAR(128),
    plan                     VARCHAR(16)  NOT NULL CHECK (plan IN ('monthly', 'annual', 'lifetime')),
    status                   VARCHAR(16)  NOT NULL CHECK (status IN ('active', 'past_due', 'on_hold', 'paused', 'cancelled', 'expired')),
    current_period_end       TIMESTAMPTZ,
    cancel_at_period_end     BOOLEAN      NOT NULL DEFAULT false,
    last_event_at            TIMESTAMPTZ,
    updated_at               TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX billing_accounts_subscription_idx ON billing_accounts (provider_subscription_id);

-- Webhook idempotency. Dodo follows Standard Webhooks (webhook-id header); RevenueCat uses event.id.
CREATE TABLE billing_events (
    event_id     VARCHAR(160) PRIMARY KEY,
    event_type   VARCHAR(64)  NOT NULL,
    processed_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);
