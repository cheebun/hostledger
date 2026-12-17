-- Servers (SPEC-servers): one row per server with its pricing columns and flags, plus disks, labels and IPs,
-- each replaced as a whole set on edit and kept in the order sent (by id). Catalog references have no
-- ON DELETE: catalogs::usage refuses to delete an entry in use. Sizes are whole MB (1024-based), port
-- speed Mbit/s; dates TEXT 'YYYY-MM-DD'; created_at / updated_at unix seconds UTC.
CREATE TABLE servers (
    id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    hostname             TEXT NOT NULL,
    plan                 TEXT,
    provider_id          BIGINT NOT NULL REFERENCES providers (id),
    location_id          BIGINT NOT NULL REFERENCES locations (id),
    os_id                BIGINT NOT NULL REFERENCES os (id),
    virt                 TEXT NOT NULL DEFAULT 'kvm',
    cpu_cores            INTEGER,
    cpu_model            TEXT,
    ram_mb               BIGINT,
    -- NULL = unlimited
    bandwidth_mb         BIGINT,
    port_speed_mbps      INTEGER,
    network_type         TEXT,
    price_cents          BIGINT NOT NULL,
    currency             TEXT NOT NULL,
    term                 TEXT NOT NULL,
    next_due_date        TEXT,
    due_day              INTEGER,
    auto_renew           BOOLEAN NOT NULL DEFAULT FALSE,
    original_price_cents BIGINT,
    original_currency    TEXT,
    original_term        TEXT,
    initial_price_cents  BIGINT,
    initial_currency     TEXT,
    promo                BOOLEAN NOT NULL DEFAULT FALSE,
    flash                BOOLEAN NOT NULL DEFAULT FALSE,
    keep                 BOOLEAN NOT NULL DEFAULT TRUE,
    active               BOOLEAN NOT NULL DEFAULT TRUE,
    transferrable        BOOLEAN NOT NULL DEFAULT FALSE,
    show_public          BOOLEAN NOT NULL DEFAULT FALSE,
    owned_since          TEXT,
    notes                TEXT NOT NULL DEFAULT '',
    created_at           BIGINT NOT NULL,
    updated_at           BIGINT NOT NULL,
    -- Flash implies Promo; the API sets promo itself, this only backs it up.
    CHECK (NOT flash OR promo)
);

CREATE INDEX servers_provider_id ON servers (provider_id);
CREATE INDEX servers_location_id ON servers (location_id);
CREATE INDEX servers_os_id ON servers (os_id);

CREATE TABLE server_disks (
    id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    server_id BIGINT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    size_mb   BIGINT NOT NULL,
    media     TEXT NOT NULL
);

CREATE INDEX server_disks_server_id ON server_disks (server_id);

CREATE TABLE server_labels (
    server_id BIGINT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    label_id  BIGINT NOT NULL REFERENCES labels (id),
    PRIMARY KEY (server_id, label_id)
);

CREATE INDEX server_labels_label_id ON server_labels (label_id);

-- address: canonical text form of an IPv4 / IPv6 address.
CREATE TABLE server_ips (
    id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    server_id BIGINT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
    address   TEXT NOT NULL,
    UNIQUE (server_id, address)
);

CREATE INDEX server_ips_address ON server_ips (address);
