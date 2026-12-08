import { useState, type FormEvent, type ReactNode } from "react"
import { RiLockPasswordLine, RiUserLine } from "@remixicon/react"
import { PasswordInput } from "@/components/password-input"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { api, errorMessage } from "@/lib/api"

function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <Card className="rounded-xl">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2 text-base">
          {icon}
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

export function Profile({
  email,
  changed,
}: {
  email: string
  changed: () => Promise<void>
}) {
  const [pending, setPending] = useState("")

  async function submit(
    event: FormEvent<HTMLFormElement>,
    kind: "account" | "password"
  ) {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    const newPassword = String(form.get("newPassword") ?? "")
    if (kind === "password" && newPassword !== form.get("confirm")) {
      toast.error("The new passwords do not match.")
      return
    }
    setPending(kind)
    try {
      await api("profile", "PUT", {
        email: form.get("email") ?? email,
        currentPassword: form.get("currentPassword"),
        newPassword: newPassword || null,
      })
      element
        .querySelectorAll<HTMLInputElement>(
          'input[type="password"], input[autocomplete$="password"]'
        )
        .forEach((input) => (input.value = ""))
      toast.success(kind === "account" ? "Email updated" : "Password changed", {
        description:
          kind === "password"
            ? "Other browsers have been signed out."
            : undefined,
      })
      await changed()
    } catch (error) {
      toast.error("Profile not saved", { description: errorMessage(error) })
    } finally {
      setPending("")
    }
  }

  const initials = email.slice(0, 2).toUpperCase()

  return (
    <>
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Profile</h1>
        <p className="text-sm text-muted-foreground">
          The administrator account for this dashboard.
        </p>
      </div>
      <div className="grid gap-5 xl:grid-cols-2">
        <Section
          icon={<RiUserLine className="size-4" />}
          title="Account"
          description="Your sign-in email."
        >
          <form onSubmit={(event) => void submit(event, "account")}>
            <FieldGroup>
              <div className="flex items-center gap-4">
                <span
                  aria-hidden
                  className="grid size-14 shrink-0 place-items-center rounded-full bg-[var(--brand)] text-lg font-semibold text-white"
                >
                  {initials}
                </span>
                <div className="grid min-w-0">
                  <strong className="truncate">{email}</strong>
                  <span className="text-muted-foreground">Administrator</span>
                </div>
              </div>
              <Field>
                <FieldLabel htmlFor="profile-email">Email</FieldLabel>
                <Input
                  id="profile-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  defaultValue={email}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="account-password">
                  Current password
                </FieldLabel>
                <PasswordInput
                  id="account-password"
                  name="currentPassword"
                  autoComplete="current-password"
                  required
                />
                <FieldDescription>
                  Required to change your email.
                </FieldDescription>
              </Field>
              <Button
                type="submit"
                className="w-fit"
                disabled={Boolean(pending)}
              >
                {pending === "account" ? "Saving…" : "Save email"}
              </Button>
            </FieldGroup>
          </form>
        </Section>
        <Section
          icon={<RiLockPasswordLine className="size-4" />}
          title="Password"
          description="Use at least 12 characters. Changing it signs out other browsers."
        >
          <form onSubmit={(event) => void submit(event, "password")}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="currentPassword">
                  Current password
                </FieldLabel>
                <PasswordInput
                  id="currentPassword"
                  name="currentPassword"
                  autoComplete="current-password"
                  required
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="newPassword">New password</FieldLabel>
                  <PasswordInput
                    id="newPassword"
                    name="newPassword"
                    autoComplete="new-password"
                    minLength={12}
                    required
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="confirm">
                    Confirm new password
                  </FieldLabel>
                  <PasswordInput
                    id="confirm"
                    name="confirm"
                    autoComplete="new-password"
                    required
                  />
                </Field>
              </div>
              <Button
                type="submit"
                className="w-fit"
                disabled={Boolean(pending)}
              >
                {pending === "password" ? "Updating…" : "Update password"}
              </Button>
            </FieldGroup>
          </form>
        </Section>
      </div>
    </>
  )
}
