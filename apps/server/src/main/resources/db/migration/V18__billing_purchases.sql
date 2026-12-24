-- One row per purchase. billing_accounts holds one row per user, so an event for one plan replaced another plan
-- that was still paid. That table is no longer read or written.
CREATE TABLE billing_purchases (
    provider             VARCHAR(16)  NOT NULL CHECK (provider IN ('DODO', 'APPLE', 'GOOGLE')),
    -- Web: subscription id, or payment id for lifetime. Stores: hash of the store transaction.
    purchase_id          VARCHAR(128) NOT NULL,
    user_id              UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    customer_id          VARCHAR(128),
    plan                 VARCHAR(16)  NOT NULL CHECK (plan IN ('monthly', 'annual', 'lifetime')),
    status               VARCHAR(16)  NOT NULL CHECK (status IN ('active', 'past_due', 'on_hold', 'paused', 'cancelled', 'expired')),
    current_period_end   TIMESTAMPTZ,
    cancel_at_period_end BOOLEAN      NOT NULL DEFAULT false,
    last_event_at        TIMESTAMPTZ  NOT NULL,
    updated_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, purchase_id)
);
CREATE INDEX billing_purchases_user_idx ON billing_purchases (user_id);

-- Old web lifetime rows have no payment id, and can carry the id of the subscription they replaced.
INSERT INTO billing_purchases (provider, purchase_id, user_id, customer_id, plan, status, current_period_end,
                               cancel_at_period_end, last_event_at, updated_at)
SELECT provider,
       CASE WHEN provider_subscription_id IS NULL OR (provider = 'DODO' AND plan = 'lifetime')
            THEN 'account:' || user_id ELSE provider_subscription_id END,
       user_id, provider_customer_id, plan, status, current_period_end, cancel_at_period_end,
       coalesce(last_event_at, updated_at), updated_at
FROM billing_accounts;
