-- Domains and misc services (SPEC-services): the servers pricing columns without the initial price,
-- Promo, Flash or Keep, plus labels and IPs kept as servers keeps them. Domain names are stored
-- lower-case by the core, so a plain UNIQUE is case-insensitive on both backends. The expiry of a
-- domain is its next_due_date. Catalog references have no ON DELETE: catalogs::usage refuses to
-- delete an entry in use.
CREATE TABLE domains (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name                 TEXT NOT NULL UNIQUE,
    registrar_id         BIGINT NOT NULL REFERENCES providers (id),
    ns1                  TEXT,
    ns2                  TEXT,
    ns3                  TEXT,
    price_cents          BIGINT NOT NULL,
    currency             TEXT NOT NULL,
    term                 TEXT NOT NULL,
    next_due_date        TEXT,
    due_day              INTEGER,
    auto_renew           BOOLEAN NOT NULL DEFAULT FALSE,
    original_price_cents BIGINT,
    original_currency    TEXT,
    original_term        TEXT,
    active               BOOLEAN NOT NULL DEFAULT TRUE,
    owned_since          TEXT,
    notes                TEXT NOT NULL DEFAULT '',
    created_at           BIGINT NOT NULL,
    updated_at           BIGINT NOT NULL
);

CREATE INDEX domains_registrar_id ON domains (registrar_id);

-- name is not unique: two plans of the same name at different providers are normal.
CREATE TABLE misc_services (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name                 TEXT NOT NULL,
    provider_id          BIGINT REFERENCES providers (id),
    price_cents          BIGINT NOT NULL,
    currency             TEXT NOT NULL,
    term                 TEXT NOT NULL,
    next_due_date        TEXT,
    due_day              INTEGER,
    auto_renew           BOOLEAN NOT NULL DEFAULT FALSE,
    original_price_cents BIGINT,
    original_currency    TEXT,
    original_term        TEXT,
    active               BOOLEAN NOT NULL DEFAULT TRUE,
    owned_since          TEXT,
    notes                TEXT NOT NULL DEFAULT '',
    created_at           BIGINT NOT NULL,
    updated_at           BIGINT NOT NULL
);

CREATE INDEX misc_services_provider_id ON misc_services (provider_id);

CREATE TABLE domain_labels (
    domain_id BIGINT NOT NULL REFERENCES domains (id) ON DELETE CASCADE,
    label_id  BIGINT NOT NULL REFERENCES labels (id),
    PRIMARY KEY (domain_id, label_id)
);

CREATE INDEX domain_labels_label_id ON domain_labels (label_id);

-- address: canonical text form of an IPv4 / IPv6 address.
CREATE TABLE domain_ips (
    id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    domain_id BIGINT NOT NULL REFERENCES domains (id) ON DELETE CASCADE,
    address   TEXT NOT NULL,
    UNIQUE (domain_id, address)
);

CREATE INDEX domain_ips_address ON domain_ips (address);

CREATE TABLE misc_labels (
    misc_id  BIGINT NOT NULL REFERENCES misc_services (id) ON DELETE CASCADE,
    label_id BIGINT NOT NULL REFERENCES labels (id),
    PRIMARY KEY (misc_id, label_id)
);

CREATE INDEX misc_labels_label_id ON misc_labels (label_id);

CREATE TABLE misc_ips (
    id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    misc_id BIGINT NOT NULL REFERENCES misc_services (id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    UNIQUE (misc_id, address)
);

CREATE INDEX misc_ips_address ON misc_ips (address);
