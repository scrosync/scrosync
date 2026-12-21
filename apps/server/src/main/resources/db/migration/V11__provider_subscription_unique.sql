-- IAPKit one-time purchases and subscriptions are bound to a store transaction; keep one owner per purchase token.
CREATE UNIQUE INDEX billing_accounts_provider_subscription_uidx
    ON billing_accounts (provider, provider_subscription_id)
    WHERE provider_subscription_id IS NOT NULL;
