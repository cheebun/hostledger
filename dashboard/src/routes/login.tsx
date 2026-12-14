import { useRef, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { CircleAlertIcon } from 'lucide-react'
import { ApiError, apiFetch } from '@/api/client'
import { Session } from '@/api/schemas'
import { sanitizeRedirect, sessionQuery } from '@/auth/gate'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { strings } from '@/strings'

export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === 'string' ? { redirect: search.redirect } : {},
  beforeLoad: async ({ context }) => {
    // Signed out (null) or core unreachable: show the form.
    const session = await context.queryClient.ensureQueryData(sessionQuery).catch(() => undefined)
    if (session) throw redirect({ to: '/' })
  },
  head: () => ({ meta: [{ title: strings.pageTitle(strings.login.title) }] }),
  component: LoginPage,
})

function errorMessage(e: unknown): string {
  if (e instanceof ApiError && e.status === 401) return strings.login.invalid
  if (e instanceof ApiError && e.status === 429) return strings.login.tooMany(e.retryAfter)
  return strings.login.failed
}

// Inputs are 44 px high (touch target); the coss Input sizes its inner <input>.
const INPUT_CLASS = '*:data-[slot=input]:h-11 *:data-[slot=input]:leading-11'

function LoginPage() {
  const { redirect: target } = Route.useSearch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [error, setError] = useState<string>()
  const passwordRef = useRef<HTMLInputElement>(null)

  const login = useMutation({
    mutationFn: (body: { email: string; password: string }) =>
      apiFetch('/api/auth/login', Session, { method: 'POST', json: body }),
    onMutate: () => setError(undefined),
    onSuccess: async (session) => {
      queryClient.setQueryData(sessionQuery.queryKey, session)
      await navigate({ href: sanitizeRedirect(target), replace: true })
    },
    onError: (e) => {
      setError(errorMessage(e))
      // Keep the email; the password is retyped.
      if (passwordRef.current) {
        passwordRef.current.value = ''
        passwordRef.current.focus()
      }
    },
  })

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    login.mutate({ email: String(form.get('email') ?? ''), password: String(form.get('password') ?? '') })
  }

  return (
    <div className="flex min-h-dvh items-center justify-center px-safe pt-safe pb-safe">
      <main id="main" tabIndex={-1} className="w-full max-w-sm px-4 py-8 outline-none">
        <p className="mb-2 font-bold text-lg">{strings.app.name}</p>
        <h1 className="mb-6 font-bold text-2xl">{strings.login.title}</h1>
        <form className="flex flex-col gap-4" onSubmit={submit}>
          {error && (
            <Alert variant="error">
              <CircleAlertIcon aria-hidden />
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          )}
          <Field>
            <FieldLabel>{strings.login.email}</FieldLabel>
            <Input name="email" type="email" autoComplete="username" required className={INPUT_CLASS} />
          </Field>
          <Field>
            <FieldLabel>{strings.login.password}</FieldLabel>
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              ref={passwordRef}
              required
              className={INPUT_CLASS}
            />
          </Field>
          <Button type="submit" className="h-11 sm:h-11" loading={login.isPending}>
            {strings.login.submit}
          </Button>
        </form>
      </main>
    </div>
  )
}
