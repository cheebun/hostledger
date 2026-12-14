// The admin the e2e core starts with (start-core.mjs) and the tests sign in as. Plain TS so Node runs it unbuilt.
export const ADMIN_EMAIL = 'e2e@example.test'
export const ADMIN_PASSWORD = 'e2e-password-1'
/** storageState of the shared signed-in session, written by auth.setup.ts. */
export const AUTH_STATE = 'e2e/.auth/state.json'
