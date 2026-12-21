-- IP whois (SPEC-extras "Data"): one row per canonical address, shared by every service it is
-- attached to (server_ips / domain_ips / misc_ips), so no foreign key; orphans are pruned by the
-- daily due sweep. A success sets the data columns and fetched_at and clears the error; a failure
-- writes only last_error*. Times: unix seconds UTC.
CREATE TABLE ip_whois (
    address       TEXT PRIMARY KEY,
    country       TEXT,
    country_code  TEXT,
    region        TEXT,
    city          TEXT,
    asn           BIGINT,
    org           TEXT,
    isp           TEXT,
    fetched_at    BIGINT,
    last_error_at BIGINT,
    last_error    TEXT
);
