import { useCallback, useEffect, useState, type FormEvent } from "react"
import {
  RiAddLine,
  RiDeleteBinLine,
  RiErrorWarningLine,
  RiShieldCheckLine,
} from "@remixicon/react"
import { confirm } from "@/components/confirm"
import { LoadingCards } from "@/components/loading"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { toast } from "@/components/ui/toast"
import { api, errorMessage } from "@/lib/api"

interface Certificate {
  id: string
  name: string
  created: number
}

const pem =
  "min-h-28 w-full rounded-md border bg-input/30 p-3 font-mono text-xs break-all"

export function Certificates() {
  const [list, setList] = useState<Certificate[]>()
  const [error, setError] = useState("")
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setList(await api<Certificate[]>("certificates"))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await api("certificates", "POST", {
        name: String(form.get("name") ?? ""),
        certificate: String(form.get("certificate") ?? ""),
        privateKey: String(form.get("privateKey") ?? ""),
      })
      toast.success("Certificate added")
      setOpen(false)
      await load()
    } catch (error) {
      toast.error("Could not add certificate", {
        description: errorMessage(error),
      })
    } finally {
      setBusy(false)
    }
  }

  async function remove(certificate: Certificate) {
    if (
      !(await confirm({
        title: `Delete “${certificate.name}”?`,
        description: "Names it covered stop using it immediately.",
        action: "Delete certificate",
        destructive: true,
      }))
    )
      return
    try {
      await api(`certificates/${certificate.id}`, "DELETE")
      toast.success("Certificate deleted")
      await load()
    } catch (error) {
      toast.error("Could not delete", { description: errorMessage(error) })
    }
  }

  const add = (
    <Button onClick={() => setOpen(true)}>
      <RiAddLine data-icon="inline-start" /> Add Certificate
    </Button>
  )

  return (
    <Card className="rounded-xl">
      <CardHeader className="gap-3 border-b">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <RiShieldCheckLine className="size-5" /> Certificates
            </CardTitle>
            <CardDescription>
              Upload certificates to secure your applications.
            </CardDescription>
          </div>
          {Boolean(list?.length) && add}
        </div>
        <div className="flex gap-2 rounded-lg bg-amber-500/15 p-3 text-xs text-amber-600 dark:text-amber-400">
          <RiErrorWarningLine className="size-4 shrink-0" />
          Certificates are used for every domain they cover, on the dashboard
          and on services. A certificate that is expired or for the wrong name
          shows browsers an error instead of your app.
        </div>
      </CardHeader>
      <CardContent className="grid gap-3">
        {error && <p className="text-destructive">{error}</p>}
        {!list && !error && <LoadingCards count={1} />}
        {list?.length === 0 && (
          <div className="grid place-items-center gap-3 py-16 text-center">
            <RiShieldCheckLine className="size-8 text-muted-foreground" />
            <p className="text-muted-foreground">
              You don't have any certificates created
            </p>
            {add}
          </div>
        )}
        {list?.map((certificate) => (
          <div
            key={certificate.id}
            className="flex items-center gap-3 rounded-lg border p-3"
          >
            <RiShieldCheckLine className="size-4 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{certificate.name}</p>
              <p className="text-xs text-muted-foreground">
                Added{" "}
                {new Date(certificate.created * 1000).toLocaleDateString()}
              </p>
            </div>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Delete ${certificate.name}`}
              onClick={() => void remove(certificate)}
            >
              <RiDeleteBinLine />
            </Button>
          </div>
        ))}
      </CardContent>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <form onSubmit={create} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Add New Certificate</DialogTitle>
              <DialogDescription>
                Upload a certificate to secure your application.
              </DialogDescription>
            </DialogHeader>
            <Field>
              <FieldLabel htmlFor="cert-name">Certificate Name</FieldLabel>
              <Input
                id="cert-name"
                name="name"
                placeholder="My Certificate"
                maxLength={48}
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cert-data">Certificate Data</FieldLabel>
              <textarea
                id="cert-data"
                name="certificate"
                className={pem}
                spellCheck={false}
                required
                placeholder={
                  "-----BEGIN CERTIFICATE-----\nMIIF…\n-----END CERTIFICATE-----"
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="cert-key">Private Key</FieldLabel>
              <textarea
                id="cert-key"
                name="privateKey"
                className={pem}
                spellCheck={false}
                required
                placeholder={
                  "-----BEGIN PRIVATE KEY-----\nMIIE…\n-----END PRIVATE KEY-----"
                }
              />
            </Field>
            <div className="flex justify-end">
              <Button type="submit" disabled={busy}>
                Create
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
