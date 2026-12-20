// The admin the e2e core starts with (start-core.mjs) and the tests sign in as. Plain TS so Node runs it unbuilt.
export const ADMIN_EMAIL = 'e2e@example.test'
export const ADMIN_PASSWORD = 'e2e-password-1'
/** storageState of the shared signed-in session, written by auth.setup.ts. */
export const AUTH_STATE = 'e2e/.auth/state.json'
/** `{ id, hostname }` of the server auth.setup.ts seeds with long values for the matrix. */
export const SEEDED_SERVER = 'e2e/.auth/server.json'
/** `{ id, name }` of the inactive domain auth.setup.ts seeds with long values (a 253-character name) for the matrix. */
export const SEEDED_DOMAIN = 'e2e/.auth/domain.json'
/** `{ id, name }` of the misc service auth.setup.ts seeds without a provider and with long values (a 255-character
 * name) for the matrix. */
export const SEEDED_MISC = 'e2e/.auth/misc.json'
/** `{ tag, ids }` of the list dataset auth.setup.ts seeds: `ids[i]` is the server of `SEEDED_LIST_SERVERS[i]`. */
export const SEEDED_LIST = 'e2e/.auth/list.json'

/**
 * The read-only list dataset, seeded once per run by auth.setup.ts; list tests narrow to it with `?q=<tag>` and
 * never change it (tests that mutate seed their own servers). Hostname: `<name>-<tag><suffix>`; provider:
 * `List <provider> <tag>`, one location and OS shared by all. e2e never fetches rates, so CHF has none: delta is
 * not converted. foxtrot carries the long values (the only label, `label-<tag>-lll…` of 63 characters, and a
 * 128-character plan); the others have no label.
 *
 * | name    | active | keep | promo | flash | price                         |
 * | ------- | ------ | ---- | ----- | ----- | ----------------------------- |
 * | alpha   | yes    | on   | yes   | no    | 5.00 USD monthly              |
 * | bravo   | yes    | off  | yes   | yes   | 48.00 USD annual              |
 * | charlie | yes    | on   | no    | no    | 25.00 USD one_time            |
 * | delta   | yes    | on   | no    | no    | 30.00 CHF quarterly (no rate) |
 * | echo    | no     | on   | no    | no    | 7.00 USD monthly              |
 * | foxtrot | no     | off  | no    | no    | 12.00 USD semiannual          |
 */
export const SEEDED_LIST_SERVERS = [
  { name: 'alpha', suffix: '.example.com', provider: 'A', active: true, keep: true, promo: true, flash: false,
    price_cents: 500, currency: 'USD', term: 'monthly' },
  { name: 'bravo', suffix: '.example.net', provider: 'B', active: true, keep: false, promo: true, flash: true,
    price_cents: 4800, currency: 'USD', term: 'annual' },
  { name: 'charlie', suffix: '', provider: 'A', active: true, keep: true, promo: false, flash: false,
    price_cents: 2500, currency: 'USD', term: 'one_time' },
  { name: 'delta', suffix: '.example.org', provider: 'C', active: true, keep: true, promo: false, flash: false,
    price_cents: 3000, currency: 'CHF', term: 'quarterly' },
  { name: 'echo', suffix: '.example.com', provider: 'B', active: false, keep: true, promo: false, flash: false,
    price_cents: 700, currency: 'USD', term: 'monthly' },
  { name: 'foxtrot', suffix: `.${'f'.repeat(63)}.example.com`, provider: 'C', active: false, keep: false, promo: false,
    flash: false, price_cents: 1200, currency: 'USD', term: 'semiannual', plan: 'p'.repeat(128) },
] as const
/** `{ tag, domains, misc }` of the service list datasets auth.setup.ts seeds: `domains[i]` is the domain of
 * `SEEDED_LIST_DOMAINS[i]`, `misc[i]` the service of `SEEDED_LIST_MISC[i]`. */
export const SEEDED_SERVICE_LIST = 'e2e/.auth/service-list.json'

/**
 * The read-only domain list dataset, seeded once per run by auth.setup.ts under its own tag (one for both service
 * datasets); list tests narrow to it with `?q=<tag>` and never change it. Name: `<name>-<tag>.<suffix>`; registrar:
 * `List <registrar> <tag>` (the providers the misc dataset uses too); each nameserver: `<ns>-<tag>.example`. CHF has
 * no rate in e2e: delta is not converted. Suffixes sort apart from names (co.uk, com, com, f…, net, org), with a
 * tie on com. foxtrot carries the long values (the only label, `label-<tag>-lll…` of 63 characters, a 63-character
 * suffix label and a long nameserver); the others have no label.
 *
 * | name    | suffix         | registrar | active | auto-renew | price                      | nameservers          |
 * | ------- | -------------- | --------- | ------ | ---------- | -------------------------- | -------------------- |
 * | alpha   | org            | A         | yes    | on         | 12.00 USD annual           | ns1.north, ns2.north |
 * | bravo   | com            | B         | yes    | off        | 1.00 USD monthly           |                      |
 * | charlie | net            | A         | yes    | off        | 30.00 USD one_time         | ns.south             |
 * | delta   | co.uk          | C         | yes    | on         | 20.00 CHF annual (no rate) |                      |
 * | echo    | com            | B         | no     | on         | 8.00 USD annual            | ns1.north            |
 * | foxtrot | `f`×63.example | C         | no     | off        | 40.00 USD biennial         | ns1.`n`×40           |
 */
export const SEEDED_LIST_DOMAINS = [
  { name: 'alpha', suffix: 'org', registrar: 'A', active: true, auto_renew: true, price_cents: 1200, currency: 'USD',
    term: 'annual', nameservers: ['ns1.north', 'ns2.north'] },
  { name: 'bravo', suffix: 'com', registrar: 'B', active: true, auto_renew: false, price_cents: 100, currency: 'USD',
    term: 'monthly', nameservers: [] },
  { name: 'charlie', suffix: 'net', registrar: 'A', active: true, auto_renew: false, price_cents: 3000,
    currency: 'USD', term: 'one_time', nameservers: ['ns.south'] },
  { name: 'delta', suffix: 'co.uk', registrar: 'C', active: true, auto_renew: true, price_cents: 2000,
    currency: 'CHF', term: 'annual', nameservers: [] },
  { name: 'echo', suffix: 'com', registrar: 'B', active: false, auto_renew: true, price_cents: 800, currency: 'USD',
    term: 'annual', nameservers: ['ns1.north'] },
  { name: 'foxtrot', suffix: `${'f'.repeat(63)}.example`, registrar: 'C', active: false, auto_renew: false,
    price_cents: 4000, currency: 'USD', term: 'biennial', nameservers: [`ns1.${'n'.repeat(40)}`] },
] as const

/**
 * The read-only misc list dataset, seeded with the domain dataset under the same tag. Name: `<name>-<tag><suffix>`;
 * provider: `List <provider> <tag>`, or none (sorts last both ways, and its row does not match "None"). CHF has no
 * rate: delta is not converted. foxtrot carries the long values (the only label, the domains' 63-character one, and
 * a 200-character suffix on the name); the others have no label.
 *
 * | name    | provider | active | auto-renew | price                         |
 * | ------- | -------- | ------ | ---------- | ----------------------------- |
 * | alpha   | B        | yes    | on         | 5.00 USD monthly              |
 * | bravo   | none     | yes    | off        | 48.00 USD annual              |
 * | charlie | A        | yes    | on         | 25.00 USD one_time            |
 * | delta   | C        | yes    | off        | 30.00 CHF quarterly (no rate) |
 * | echo    | none     | no     | on         | 7.00 USD monthly              |
 * | foxtrot | A        | no     | off        | 12.00 USD semiannual          |
 */
export const SEEDED_LIST_MISC = [
  { name: 'alpha', suffix: '', provider: 'B', active: true, auto_renew: true, price_cents: 500, currency: 'USD',
    term: 'monthly' },
  { name: 'bravo', suffix: '', provider: null, active: true, auto_renew: false, price_cents: 4800, currency: 'USD',
    term: 'annual' },
  { name: 'charlie', suffix: '', provider: 'A', active: true, auto_renew: true, price_cents: 2500, currency: 'USD',
    term: 'one_time' },
  { name: 'delta', suffix: '', provider: 'C', active: true, auto_renew: false, price_cents: 3000, currency: 'CHF',
    term: 'quarterly' },
  { name: 'echo', suffix: '', provider: null, active: false, auto_renew: true, price_cents: 700, currency: 'USD',
    term: 'monthly' },
  { name: 'foxtrot', suffix: `-${'f'.repeat(200)}`, provider: 'A', active: false, auto_renew: false,
    price_cents: 1200, currency: 'USD', term: 'semiannual' },
] as const
