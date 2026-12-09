import { RiArrowRightLine, RiRocket2Line, RiServerLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { go, openService } from "@/lib/route"
import type { Dashboard } from "@/lib/api"

const DATABASES = ["postgres", "libsql", "redis", "qdrant"]
const DAY = 86_400

function ago(now: number, seconds: number) {
  const diff = Math.max(0, now - seconds)
  if (diff < 60) return "just now"
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`
  if (diff < DAY) return `${Math.floor(diff / 3600)} h ago`
  const days = Math.floor(diff / DAY)
  return `${days} day${days === 1 ? "" : "s"} ago`
}

const dot = {
  running: "bg-amber-400 animate-pulse",
  done: "bg-emerald-500",
  error: "bg-red-500",
} as const

function Stat({
  label,
  value,
  note,
}: {
  label: string
  value: number
  note: string
}) {
  return (
    <div className="home-stat rounded-xl border bg-card p-5">
      <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
        {label}
      </p>
      <p className="mt-4 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  )
}

export function Home({ data, email }: { data: Dashboard; email: string }) {
  const name = email.split("@")[0].split(/[._-]/)[0]
  const greeting = name ? name[0].toUpperCase() + name.slice(1) : "there"
  const services = data.services
  const databases = services.filter((s) =>
    DATABASES.includes(s.template ?? "")
  ).length
  const running = services.filter((s) => s.state === "running").length
  const errored = services.filter(
    (s) =>
      s.lastDeploy === "error" ||
      (s.state &&
        !["running", "created"].includes(s.state) &&
        s.state !== "exited")
  ).length
  const now = data.time
  const week = now - 7 * DAY
  const deploys = data.recentDeployments.filter((d) => d.started >= week).length
  const byId = new Map(services.map((s) => [s.id, s]))

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">
          Welcome back, {greeting}
        </h1>
        <Button variant="outline" onClick={() => go("projects")}>
          Go to projects <RiArrowRightLine />
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Projects"
          value={data.projects.length}
          note={`${data.projects.length} environment${data.projects.length === 1 ? "" : "s"}`}
        />
        <Stat
          label="Services"
          value={services.length}
          note={`${services.length - databases} apps · ${databases} db`}
        />
        <Stat label="Deploys / 7d" value={deploys} note="latest 10 recorded" />
        <div className="home-stat rounded-xl border bg-card p-5">
          <p className="text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
            Status
          </p>
          <ul className="mt-3 grid gap-1.5 text-sm">
            {[
              ["bg-emerald-500", running, "running"],
              ["bg-red-500", errored, "errored"],
              [
                "bg-muted-foreground/50",
                services.length - running - errored,
                "idle",
              ],
            ].map(([color, count, label]) => (
              <li key={label} className="flex items-center gap-2">
                <span className={`size-1.5 rounded-full ${color}`} />
                <span className="w-6 font-medium tabular-nums">{count}</span>
                <span className="text-muted-foreground">{label}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="home-activity overflow-hidden rounded-xl border bg-card">
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <RiRocket2Line className="size-4" /> Recent deployments
          </h2>
          <button
            className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            onClick={() => go("projects")}
          >
            view all <RiArrowRightLine className="size-3.5" />
          </button>
        </div>
        {data.recentDeployments.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            No deployments yet.
          </p>
        ) : (
          <ul className="divide-y">
            {data.recentDeployments.map((d) => {
              const service = byId.get(d.service)
              return (
                <li key={`${d.service}-${d.started}`}>
                  <button
                    className="group flex w-full items-center gap-3 px-5 py-4 text-left hover:bg-muted/40"
                    onClick={() => openService(d.service, "logs")}
                  >
                    <span
                      className={`size-1.5 shrink-0 rounded-full ${dot[d.status]}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">
                        {service?.name ?? d.service}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {service?.project ?? "deleted"} ·{" "}
                        {service?.build ?? "image"}
                      </span>
                    </span>
                    <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:flex">
                      <RiServerLine className="size-3.5" /> {data.host.hostname}
                    </span>
                    <span className="w-14 text-right text-xs text-muted-foreground">
                      {d.status}
                    </span>
                    <span className="w-20 text-right text-xs text-muted-foreground">
                      {ago(now, d.started)}
                    </span>
                    <span className="flex items-center gap-1 text-xs text-muted-foreground group-hover:text-foreground">
                      logs <RiArrowRightLine className="size-3.5" />
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
