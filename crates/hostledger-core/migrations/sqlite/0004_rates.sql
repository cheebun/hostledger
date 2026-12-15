-- Exchange rates (SPEC-pricing): units of each currency per 1 USD × 10^10, fixed point; USD itself
-- is 10^10. updated_at / fetched_at / last_error_at: unix seconds UTC.
CREATE TABLE exchange_rates (
    currency    TEXT PRIMARY KEY,
    per_usd_e10 BIGINT NOT NULL,
    updated_at  BIGINT NOT NULL
);

-- Exactly one row (id = 1): the last successful fetch and the last error, if any.
CREATE TABLE exchange_rates_meta (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    source_date   TEXT,
    fetched_at    BIGINT,
    last_error_at BIGINT,
    last_error    TEXT
);

INSERT INTO exchange_rates_meta (id) VALUES (1);
