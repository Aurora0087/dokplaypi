import { useCallback, useEffect, useState, type FormEvent } from "react"
import {
  RiDownload2Line,
  RiGlobalLine,
  RiShieldCheckLine,
} from "@remixicon/react"
import { Choice } from "@/components/choice"
import { LoadingLines } from "@/components/loading"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { api, errorMessage } from "@/lib/api"

interface HttpsSettings {
  domain: string
  email: string
  https: boolean
  provider: "letsencrypt" | "custom" | "local"
  available: boolean
  status: Record<string, string>
}

const providers = [
  { value: "letsencrypt", label: "Let's Encrypt" },
  { value: "custom", label: "Uploaded certificate" },
  { value: "local", label: "Pi’s local CA (.local names)" },
]

/** Dokploy-style server domain + HTTPS settings. */
export function ServerDomain() {
  const [saved, setSaved] = useState<HttpsSettings>()
  const [form, setForm] = useState<HttpsSettings>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    try {
      const next = await api<HttpsSettings>("https")
      setSaved(next)
      setForm((current) => current ?? next)
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [])

  const requesting = Object.values(saved?.status ?? {}).some((s) =>
    s.startsWith("requesting")
  )
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0)
    const timer = window.setInterval(
      () => !document.hidden && void load(),
      requesting ? 3_000 : 30_000
    )
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [load, requesting])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    setBusy(true)
    try {
      await api("https", "PUT", {
        domain: form.domain,
        email: form.email,
        https: form.https,
        provider: form.provider,
      })
      toast.success("Server domain saved", {
        description:
          form.https && form.provider === "letsencrypt"
            ? "Requesting a certificate from Let's Encrypt…"
            : undefined,
      })
      setForm(undefined)
      await load()
    } catch (error) {
      toast.error("Could not save", { description: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const set = (patch: Partial<HttpsSettings>) =>
    setForm((current) => (current ? { ...current, ...patch } : current))
  const status = saved?.domain ? saved.status[saved.domain] : undefined

  return (
    <Card className="rounded-xl">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2 text-base">
          <RiGlobalLine className="size-5" /> Server Domain
        </CardTitle>
        <CardDescription>
          Add a domain to your server application.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="text-destructive">{error}</p>}
        {!form && !error && <LoadingLines lines={4} />}
        {form && (
          <form onSubmit={save} className="grid gap-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="server-domain">Domain</FieldLabel>
                <Input
                  id="server-domain"
                  value={form.domain}
                  placeholder="app.example.com"
                  onChange={(e) =>
                    set({ domain: e.target.value.toLowerCase() })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="acme-email">
                  Let's Encrypt Email
                </FieldLabel>
                <Input
                  id="acme-email"
                  type="email"
                  value={form.email}
                  placeholder="you@example.com"
                  onChange={(e) => set({ email: e.target.value })}
                />
              </Field>
            </div>
            <label className="flex items-center justify-between gap-4 rounded-lg border p-4">
              <span className="grid gap-0.5">
                <span className="font-medium">HTTPS</span>
                <span className="text-muted-foreground">
                  Automatically provision SSL Certificate.
                </span>
              </span>
              <Switch
                checked={form.https}
                disabled={!form.available}
                onCheckedChange={(https) => set({ https })}
              />
            </label>
            {form.https && (
              <Field>
                <FieldLabel htmlFor="provider">Certificate Provider</FieldLabel>
                <Choice
                  id="provider"
                  value={form.provider}
                  onValueChange={(provider) =>
                    set({ provider: provider as HttpsSettings["provider"] })
                  }
                  options={providers}
                />
                <FieldDescription>
                  {form.provider === "letsencrypt"
                    ? "The domain’s DNS must point at your public IP, and your router must forward port 80 and 443 to this Pi. Certificates renew automatically."
                    : form.provider === "custom"
                      ? "Add the certificate under Settings → Certificates. It is used for every name it covers."
                      : "For .local names on your own network. Install the Pi’s certificate on each device (below)."}
                </FieldDescription>
              </Field>
            )}
            {status && (
              <p className="flex flex-wrap items-center gap-2 text-xs">
                <Badge
                  variant={
                    status.startsWith("error") ? "destructive" : "secondary"
                  }
                >
                  {status === "active"
                    ? "Certificate active"
                    : status.startsWith("error")
                      ? "Certificate failed"
                      : "Requesting…"}
                </Badge>
                {status.startsWith("error") && (
                  <span className="break-all text-muted-foreground">
                    {status.slice(7)}
                  </span>
                )}
              </p>
            )}
            {!form.available && (
              <p className="text-xs text-muted-foreground">
                HTTPS needs Dokplaypi started with <code>--proxy</code>.
              </p>
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={busy}>
                Save
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  )
}

/** Download + install steps for the Pi's local CA. */
export function LocalCertificate() {
  return (
    <Card className="rounded-xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <RiShieldCheckLine className="size-4" /> Local HTTPS (.local names)
        </CardTitle>
        <CardDescription>
          App names like <code>files.local</code> also work over HTTPS. Public
          certificate authorities never sign .local names, so the Pi signs them
          itself. Install its certificate once per device to remove the browser
          warning. It can only vouch for .local names.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-xs text-muted-foreground">
        <a
          href="/api/ca.crt"
          download="dokplaypi-ca.crt"
          className={buttonVariants({ variant: "outline", className: "w-fit" })}
        >
          <RiDownload2Line data-icon="inline-start" /> Download certificate
        </a>
        <p>
          <b className="text-foreground">Android:</b> Settings → Security →
          Encryption &amp; credentials → Install a certificate → CA.{" "}
          <b className="text-foreground">iPhone:</b> install the profile, then
          enable it in General → About → Certificate Trust Settings.{" "}
          <b className="text-foreground">Windows/macOS:</b> add it to trusted
          roots / System keychain. <b className="text-foreground">Linux:</b>{" "}
          <code>sudo trust anchor dokplaypi-ca.crt</code>.
        </p>
      </CardContent>
    </Card>
  )
}
