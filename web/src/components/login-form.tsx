import { useState, type FormEvent } from "react"
import { RiArrowRightLine } from "@remixicon/react"
import { BrandMark } from "@/components/brand-mark"
import { useBranding } from "@/lib/branding"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/password-input"
import artwork from "@/assets/login.webp"
import { api, errorMessage, type Session } from "@/lib/api"

export function LoginForm({
  session,
  onSignedIn,
}: {
  session: Session
  onSignedIn: () => Promise<void>
}) {
  const brand = useBranding()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const setup = session.needsSetup && session.canSetup
  const needsTunnel = session.needsSetup && !session.canSetup

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setPending(true)
    setError("")
    try {
      await api("session", "POST", {
        email: form.get("email"),
        password: form.get("password"),
      })
      await onSignedIn()
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <main className="brand-backdrop grid min-h-svh place-items-center px-5 py-10 font-sans">
      <Card className="w-full max-w-3xl overflow-hidden rounded-2xl p-0 shadow-2xl ring-1 ring-white/10">
        <CardContent className="grid p-0 md:grid-cols-[1fr_0.85fr]">
          <div className="p-7 sm:p-10">
            <div className="mb-10 flex items-center gap-2 font-semibold">
              <BrandMark />
              {brand.name}
            </div>
            {needsTunnel ? (
              <div className="grid gap-4">
                <h1 className="text-2xl font-semibold">Set up your account</h1>
                <p className="text-sm text-muted-foreground">
                  Open an SSH tunnel to the Pi for first-time setup. Create your
                  email and password at{" "}
                  <a className="underline" href="http://127.0.0.1:8787">
                    localhost:8787
                  </a>
                  , then return here to sign in.
                </p>
                <code className="rounded-md bg-muted p-3 text-xs break-all">
                  ssh -N -L 8787:127.0.0.1:8787 aurora@pizero.local
                </code>
                <Button
                  variant="outline"
                  onClick={() => window.location.reload()}
                >
                  Check setup
                </Button>
              </div>
            ) : (
              <form onSubmit={(event) => void submit(event)}>
                <FieldGroup>
                  <div className="grid gap-2">
                    <h1 className="text-2xl font-semibold">
                      {setup ? "Create your account" : "Sign in"}
                    </h1>
                    <p className="text-sm text-muted-foreground">
                      {setup
                        ? "Set the administrator credentials for this Pi."
                        : "Manage your Raspberry Pi services."}
                    </p>
                  </div>
                  {error && (
                    <Alert variant="destructive">
                      <AlertTitle>Sign-in failed</AlertTitle>
                      <AlertDescription>{error}</AlertDescription>
                    </Alert>
                  )}
                  <Field>
                    <FieldLabel htmlFor="email">Email</FieldLabel>
                    <Input
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      required
                      maxLength={254}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="password">Password</FieldLabel>
                    <PasswordInput
                      id="password"
                      name="password"
                      autoComplete={setup ? "new-password" : "current-password"}
                      required
                      minLength={setup ? 12 : undefined}
                      maxLength={256}
                    />
                    {setup && (
                      <FieldDescription>
                        Use at least 12 characters.
                      </FieldDescription>
                    )}
                  </Field>
                  <Button
                    type="submit"
                    variant="push"
                    size="lg"
                    disabled={pending}
                    loading={pending}
                  >
                    {setup ? "Create account" : "Sign in"}
                    <RiArrowRightLine data-icon="inline-end" />
                  </Button>
                  {!setup && (
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer select-none hover:text-foreground">
                        Forgot password?
                      </summary>
                      <p className="mt-2">SSH into the Pi and run:</p>
                      <code className="mt-1 block rounded-md bg-muted px-2 py-1.5 font-mono text-foreground">
                        ~/dokplaypi/dokplaypi reset-password
                      </code>
                    </details>
                  )}
                </FieldGroup>
              </form>
            )}
          </div>
          <div
            className="relative order-first flex h-36 flex-col justify-end gap-2 bg-black bg-cover bg-center p-6 text-white md:order-none md:h-auto md:min-h-[34rem] md:p-8"
            style={{ backgroundImage: `url(${artwork})` }}
          >
            <div className="absolute inset-0 bg-linear-to-t from-black/85 via-black/20 to-transparent" />
            <span className="relative font-mono text-xs tracking-wider uppercase">
              Raspberry Pi Zero 2 W
            </span>
            <p className="relative hidden max-w-56 text-3xl font-medium tracking-tight md:block">
              {brand.tagline}
            </p>
          </div>
        </CardContent>
      </Card>
    </main>
  )
}
