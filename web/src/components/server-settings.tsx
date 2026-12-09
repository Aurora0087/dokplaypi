import { confirm } from "@/components/confirm"
import { useState, type ReactNode } from "react"
import {
  RiBrushLine,
  RiDatabase2Line,
  RiFileCopyLine,
  RiHardDrive2Line,
  RiHammerLine,
  RiQuestionLine,
  RiServerLine,
} from "@remixicon/react"
import { Tip } from "@/components/tip"
import { Whitelabel } from "@/components/whitelabel"
import { LocalCertificate, ServerDomain } from "@/components/server-domain"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Switch } from "@/components/ui/switch"
import type { Dashboard } from "@/lib/api"
import type { Run } from "@/lib/route"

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
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  )
}

export function ServerSettings({
  data,
  busy,
  run,
}: {
  data: Dashboard
  busy: boolean
  run: Run
}) {
  const [output, setOutput] = useState<{ title: string; text: string }>()
  const [copied, setCopied] = useState(false)
  const { host } = data
  const mib = (kib: number) => `${Math.round(kib / 1024)} MiB`
  const gib = (kib: number) => `${(kib / 1024 ** 2).toFixed(1)} GiB`
  const reserved = data.services
    .filter((service) => service.state === "running")
    .reduce((total, service) => total + service.memory, 0)
  const address = data.domainSuffix
    ? `dokplaypi${data.domainSuffix}`
    : (data.lanHost ?? `${host.hostname}.local`)

  async function action(path: string, title: string, question?: string) {
    if (
      question &&
      !(await confirm({ title: question, action: "Delete", destructive: true }))
    )
      return
    const reply = await run(`server/${path}`, "POST")
    if (reply)
      setOutput({
        title,
        text: (reply.result as { output: string }).output || "Nothing to do.",
      })
  }

  const rows = [
    ["Memory", `${mib(host.memoryUsed)} of ${mib(host.memoryTotal)}`],
    ["Reserved by running services", `${reserved} MiB`],
    ["Disk", `${gib(host.diskUsed)} of ${gib(host.diskTotal)}`],
    ["Load (1 min)", host.load],
  ]

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Server</h1>

      <Section
        icon={<RiServerLine className="size-4" />}
        title="Web server"
        description="Clean up Docker and check disk usage on this Pi."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void action("space", "Docker disk usage")}
          >
            <RiHardDrive2Line data-icon="inline-start" /> Space
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void action(
                "images",
                "Removed images",
                "Delete all Docker images that no container uses?"
              )
            }
          >
            <RiBrushLine data-icon="inline-start" /> Remove unused images
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              void action(
                "builds",
                "Cleared build cache",
                "Delete the Docker build cache?"
              )
            }
          >
            <RiHammerLine data-icon="inline-start" /> Clear build cache
          </Button>
        </div>
        {output && (
          <div className="grid gap-2">
            <strong>{output.title}</strong>
            <pre className="max-h-60 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
              {output.text}
            </pre>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-4 text-muted-foreground">
          <span className="flex items-center gap-1">
            Server IP: <span className="font-mono">{address}</span>
            <Tip label={copied ? "Copied" : "Copy address"}>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Copy server address"
                onClick={() =>
                  void navigator.clipboard
                    ?.writeText(address)
                    .then(() => setCopied(true))
                }
              >
                <RiFileCopyLine />
              </Button>
            </Tip>
          </span>
          <span>Version: v{data.version}</span>
          <label className="flex items-center gap-2 text-foreground">
            <Switch
              checked={data.dailyCleanup}
              disabled={busy}
              onCheckedChange={(dailyCleanup) =>
                void run("server", "PUT", { dailyCleanup })
              }
            />
            Daily Docker cleanup
            <Tip
              label={
                data.lastCleanup
                  ? `Removes unused images and build cache once a day. Last run ${new Date(data.lastCleanup * 1000).toLocaleString()}.`
                  : "Removes unused images and build cache once a day. Volumes and running services are kept."
              }
            >
              <button
                type="button"
                aria-label="About daily cleanup"
                className="text-muted-foreground"
              >
                <RiQuestionLine className="size-4" />
              </button>
            </Tip>
          </label>
        </div>
      </Section>

      <Section
        icon={<RiDatabase2Line className="size-4" />}
        title="Capacity"
        description={`${host.hostname} · Raspberry Pi Zero 2 W`}
      >
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {rows.map(([label, value]) => (
            <div key={label} className="grid gap-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-mono">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <ServerDomain />
      {data.https && <LocalCertificate />}
      <Whitelabel busy={busy} run={run} />
    </>
  )
}
