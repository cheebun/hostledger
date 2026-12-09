import { z } from 'zod'

// The CSP has no 'unsafe-eval': Zod's JIT probes `new Function`, which the browser reports as a CSP violation even
// though Zod catches it. Import `z` from here, never from 'zod', so this runs before any schema is built.
z.config({ jitless: true })

export { z }
