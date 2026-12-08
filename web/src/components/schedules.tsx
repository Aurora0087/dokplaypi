import { Choice } from "@/components/choice"
import { useCallback, useEffect, useState, type FormEvent } from "react"
import {
  RiAddCircleLine,
  RiDeleteBinLine,
  RiEditLine,
  RiInformationLine,
  RiPlayLine,
  RiTimeLine,
} from "@remixicon/react"
import { confirm } from "@/components/confirm"
import { LoadingCards } from "@/components/loading"
import { Tip } from "@/components/tip"
import { Badge } from "@/components/ui/badge"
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { api, errorMessage, type Dashboard } from "@/lib/api"

interface Run {
  started: number
  finished: number
  ok: boolean
  output: string
}

interface Task {
  id: string
  name: string
  description: string
  cron: string
  timezone: "UTC" | "local"
  script: string
  target: string
  enabled: boolean
  runs: Run[]
  next: number | null
  running: boolean
}

const presets = [
  ["Every minute", "* * * * *"],
  ["Every 15 minutes", "*/15 * * * *"],
  ["Every hour", "0 * * * *"],
  ["Every day at midnight", "0 0 * * *"],
  ["Every Sunday at midnight", "0 0 * * 0"],
  ["First day of every month", "0 0 1 * *"],
]

const when = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })

function Editor({
  task,
  data,
  saved,
  service,
}: {
  task?: Task
  data: Dashboard
  saved: () => void
  service?: string
}) {
  const [cron, setCron] = useState(task?.cron ?? "0 0 * * *")
  const [enabled, setEnabled] = useState(task?.enabled ?? true)
  const [script, setScript] = useState(
    task?.script ?? '# Runs with /bin/sh\necho "Hello, world!"\n'
  )
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await api(task ? `tasks/${task.id}` : "tasks", task ? "PUT" : "POST", {
        name: form.get("name"),
        description: form.get("description"),
        cron,
        timezone: form.get("timezone"),
        target: form.get("target"),
        script,
        enabled,
      })
      toast.success(task ? "Schedule saved" : "Schedule created")
      saved()
    } catch (error) {
      toast.error("Schedule not saved", { description: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  const lines = script.split("\n").length
  return (
    <form onSubmit={(event) => void submit(event)} className="px-4 pb-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="task-name">Task name</FieldLabel>
          <Input
            id="task-name"
            name="name"
            required
            maxLength={64}
            defaultValue={task?.name}
            placeholder="Daily database backup"
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="task-description">Description</FieldLabel>
          <Input
            id="task-description"
            name="description"
            maxLength={200}
            defaultValue={task?.description}
            placeholder="Backs up the database every day at midnight"
          />
          <FieldDescription>Optional.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="task-cron" className="flex items-center gap-1">
            Schedule
            <Tip label="Five fields: minute, hour, day of month, month, day of week. @daily and @hourly also work.">
              <RiInformationLine className="size-3.5 text-muted-foreground" />
            </Tip>
          </FieldLabel>
          <Choice
            aria-label="Predefined schedule"
            value={presets.some(([, value]) => value === cron) ? cron : ""}
            onValueChange={(next) => next && setCron(next)}
            options={[
              { value: "", label: "Custom" },
              ...presets.map(([label, value]) => ({ value, label })),
            ]}
          />
          <Input
            id="task-cron"
            value={cron}
            onChange={(event) => setCron(event.target.value)}
            className="font-mono"
            placeholder="0 0 * * *"
            required
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="task-timezone">Timezone</FieldLabel>
            <Choice
              id="task-timezone"
              name="timezone"
              defaultValue={task?.timezone ?? "local"}
              options={[
                {
                  value: "local",
                  label: `Pi time (${data.timezone || "local"})`,
                },
                { value: "UTC", label: "UTC" },
              ]}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="task-target">Run on</FieldLabel>
            <Choice
              id="task-target"
              name="target"
              defaultValue={task?.target ?? service ?? "host"}
              options={[
                { value: "host", label: "The Pi" },
                ...data.services.map((service) => ({
                  value: service.id,
                  label: `Inside ${service.name}`,
                })),
              ]}
            />
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor="task-script">Script</FieldLabel>
          <div className="flex max-h-80 min-h-48 overflow-auto rounded-md border bg-[oklch(0.16_0.01_260)] font-mono text-xs text-[oklch(0.92_0_0)]">
            <pre
              aria-hidden
              className="shrink-0 border-r border-white/10 px-2 py-2 text-right text-white/40 select-none"
            >
              {Array.from({ length: lines }, (_, index) => index + 1).join(
                "\n"
              )}
            </pre>
            <textarea
              id="task-script"
              value={script}
              onChange={(event) => setScript(event.target.value)}
              spellCheck={false}
              rows={Math.max(10, lines)}
              className="min-w-0 flex-1 resize-none bg-transparent px-3 py-2 leading-[inherit] outline-none"
              onKeyDown={(event) => {
                if (event.key !== "Tab") return
                event.preventDefault()
                const target = event.currentTarget
                const { selectionStart: start, selectionEnd: end } = target
                setScript(`${script.slice(0, start)}  ${script.slice(end)}`)
                requestAnimationFrame(() =>
                  target.setSelectionRange(start + 2, start + 2)
                )
              }}
            />
          </div>
          <FieldDescription>
            Scripts on the Pi run as the Dokplaypi user, which controls Docker.
            They stop after 10 minutes.
          </FieldDescription>
        </Field>
        <label className="flex items-center gap-2">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          Enabled
        </label>
        <Button type="submit" size="lg" disabled={busy}>
          {task ? "Save schedule" : "Create schedule"}
        </Button>
      </FieldGroup>
    </form>
  )
}

/** All schedules, or with `service` only that service's (as a service tab). */
export function Schedules({
  data,
  service,
}: {
  data: Dashboard
  service?: string
}) {
  const [tasks, setTasks] = useState<Task[]>()
  const [editing, setEditing] = useState<Task | "new">()
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    try {
      const all = await api<Task[]>("tasks")
      setTasks(service ? all.filter((task) => task.target === service) : all)
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [service])

  const running = tasks?.some((task) => task.running)
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0)
    const timer = window.setInterval(
      () => !document.hidden && void load(),
      running ? 2_000 : 15_000
    )
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [load, running])

  async function act(task: Task, action: "run" | "delete") {
    try {
      if (action === "delete") {
        if (
          !(await confirm({
            title: `Delete “${task.name}”?`,
            description: "Its run history is deleted too.",
            action: "Delete schedule",
            destructive: true,
          }))
        )
          return
        await api(`tasks/${task.id}`, "DELETE")
        toast.success("Schedule deleted")
      } else {
        await api(`tasks/${task.id}/run`, "POST")
        toast.info(`Running ${task.name}`)
      }
      await load()
    } catch (error) {
      toast.error("Action failed", { description: errorMessage(error) })
    }
  }

  const target = (id: string) =>
    id === "host"
      ? "The Pi"
      : (data.services.find((service) => service.id === id)?.name ?? id)

  return (
    <>
      <Card className="rounded-xl">
        <CardHeader className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid gap-1">
            <CardTitle className="text-xl">Scheduled tasks</CardTitle>
            <CardDescription>
              {service
                ? "Run scripts inside this service on a schedule."
                : "Run scripts automatically on a schedule, on the Pi or inside a service."}
            </CardDescription>
          </div>
          {Boolean(tasks?.length) && (
            <Button onClick={() => setEditing("new")}>
              <RiAddCircleLine data-icon="inline-start" /> Add schedule
            </Button>
          )}
        </CardHeader>
        <CardContent className="grid gap-3">
          {error && <p className="text-destructive">{error}</p>}
          {!tasks && !error && <LoadingCards count={2} />}
          {tasks?.length === 0 && (
            <div className="grid place-items-center gap-3 py-16 text-center">
              <RiTimeLine className="size-8 text-muted-foreground" />
              <div className="grid gap-1">
                <strong className="text-base">No scheduled tasks</strong>
                <p className="text-muted-foreground">
                  Create your first scheduled task to automate your work.
                </p>
              </div>
              <Button variant="outline" onClick={() => setEditing("new")}>
                <RiAddCircleLine data-icon="inline-start" /> Add schedule
              </Button>
            </div>
          )}
          {tasks?.map((task) => {
            const last = task.runs[0]
            return (
              <div key={task.id} className="grid gap-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="mr-auto grid min-w-0 gap-1">
                    <strong className="flex flex-wrap items-center gap-2">
                      {task.name}
                      {!task.enabled && <Badge variant="outline">Paused</Badge>}
                      {task.running && <Badge>Running</Badge>}
                    </strong>
                    {task.description && (
                      <span className="text-muted-foreground">
                        {task.description}
                      </span>
                    )}
                    <span className="text-muted-foreground">
                      <code className="font-mono">{task.cron}</code> ·{" "}
                      {task.timezone === "UTC" ? "UTC" : "Pi time"} ·{" "}
                      {target(task.target)}
                      {task.next ? ` · Next ${when(task.next)}` : ""}
                    </span>
                  </div>
                  <div className="flex gap-1">
                    <Tip label="Run now">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Run ${task.name} now`}
                        disabled={task.running}
                        onClick={() => void act(task, "run")}
                      >
                        <RiPlayLine />
                      </Button>
                    </Tip>
                    <Tip label="Edit">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Edit ${task.name}`}
                        onClick={() => setEditing(task)}
                      >
                        <RiEditLine />
                      </Button>
                    </Tip>
                    <Tip label="Delete">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Delete ${task.name}`}
                        onClick={() => void act(task, "delete")}
                      >
                        <RiDeleteBinLine />
                      </Button>
                    </Tip>
                  </div>
                </div>
                {last && (
                  <details>
                    <summary className="cursor-pointer text-muted-foreground">
                      Last run {when(last.started)} ·{" "}
                      <span
                        className={
                          last.ok ? "text-emerald-500" : "text-destructive"
                        }
                      >
                        {last.ok ? "Succeeded" : "Failed"}
                      </span>{" "}
                      in {last.finished - last.started}s
                    </summary>
                    <pre className="mt-2 max-h-60 overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap">
                      {last.output || "No output."}
                    </pre>
                  </details>
                )}
              </div>
            )
          })}
        </CardContent>
      </Card>
      <Sheet
        open={Boolean(editing)}
        onOpenChange={(open) => !open && setEditing(undefined)}
      >
        {editing && (
          <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-xl">
            <SheetHeader>
              <SheetTitle>
                {editing === "new" ? "Create schedule" : "Edit schedule"}
              </SheetTitle>
              <SheetDescription>
                Run a script at a set time or interval.
              </SheetDescription>
            </SheetHeader>
            <Editor
              key={editing === "new" ? "new" : editing.id}
              task={editing === "new" ? undefined : editing}
              data={data}
              service={service}
              saved={() => {
                setEditing(undefined)
                void load()
              }}
            />
          </SheetContent>
        )}
      </Sheet>
    </>
  )
}
