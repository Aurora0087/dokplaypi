import type { FormEvent } from "react"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { PasswordInput } from "@/components/password-input"

export interface DeployCredentials {
  username?: string
  currentUsername?: string
  password: string
}

export function DeployForm({
  template,
  busy,
  deploy,
}: {
  template: string
  busy: boolean
  deploy: (credentials?: DeployCredentials) => void
}) {
  const fileBrowser = template === "filebrowser"
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const password = String(form.get("password") ?? "")
    deploy(
      password
        ? {
            password,
            ...(fileBrowser
              ? {
                  username: String(form.get("username")).trim(),
                  currentUsername:
                    String(form.get("currentUsername")).trim() || "admin",
                }
              : {}),
          }
        : undefined
    )
  }

  return (
    <form onSubmit={submit}>
      <FieldGroup>
        {fileBrowser && (
          <>
            <Field>
              <FieldLabel htmlFor="current-username">
                Current username
              </FieldLabel>
              <Input
                id="current-username"
                name="currentUsername"
                defaultValue="admin"
                maxLength={48}
                autoComplete="off"
              />
              <FieldDescription>
                Used when a saved database already exists.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="new-username">New username</FieldLabel>
              <Input
                id="new-username"
                name="username"
                defaultValue="admin"
                pattern="[A-Za-z][A-Za-z0-9_.\-]{0,47}"
                required
                autoComplete="username"
              />
            </Field>
          </>
        )}
        <Field>
          <FieldLabel htmlFor="deploy-password">New password</FieldLabel>
          <PasswordInput
            id="deploy-password"
            name="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={72}
            required
          />
          <FieldDescription>
            {fileBrowser
              ? "Updates the saved account in place and keeps your files."
              : "Sets the Pi-hole web password for this container. Pi-hole sign-in only uses a password."}
          </FieldDescription>
        </Field>
        <Button type="submit" disabled={busy}>
          Deploy with credentials
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => deploy()}
        >
          Deploy and keep current login
        </Button>
      </FieldGroup>
    </form>
  )
}
