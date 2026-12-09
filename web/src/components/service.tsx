import { Schedules } from "@/components/schedules"
import { Switch } from "@/components/ui/switch"
import { Choice } from "@/components/choice"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactNode,
} from "react"
import { toast } from "@/components/ui/toast"
import { confirm } from "@/components/confirm"
import {
  RiArrowRightUpLine,
  RiPlayLine,
  RiRefreshLine,
  RiRocketLine,
  RiStopLine,
} from "@remixicon/react"
import { DeployForm, type DeployCredentials } from "@/components/deploy-form"
import { AppIcon } from "@/components/app-icon"
import { BuildFields } from "@/components/build-fields"
import { LoadingLines, LoadingPanel } from "@/components/loading"
import { Status } from "@/components/status"
import { Alert, AlertDescription } from "@/components/ui/alert"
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  api,
  errorMessage,
  type ContainerStats,
  type Dashboard,
  type Deployment,
  type Service,
  type ServiceConfig,
} from "@/lib/api"
import { go, takeRequestedTab, type Run } from "@/lib/route"

const Terminal = lazy(() => import("@/components/terminal"))

const textarea =
  "min-h-48 w-full rounded-md border bg-transparent p-3 font-mono text-xs"
const output =
  "max-h-[55svh] overflow-auto rounded-lg bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap"

/** Loads a resource, then reloads it on an interval while mounted. */
function usePoll<T>(path: string, interval: number) {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState("")
  const load = useCallback(async () => {
    try {
      setValue(await api<T>(path))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [path])
  useEffect(() => {
    let timer = 0
    let stopped = false
    // Waiting for each reply keeps slow requests from piling up on the Pi.
    async function tick() {
      if (!document.hidden) await load()
      if (!stopped) timer = window.setTimeout(tick, interval)
    }
    timer = window.setTimeout(tick, 0)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [load, interval])
  return { value, error, load }
}

function Panel({
  title,
  description,
  children,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <Card className="rounded-xl">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">{children}</CardContent>
    </Card>
  )
}

function Deployments({ id }: { id: string }) {
  const { value, error } = usePoll<Deployment[]>(
    `services/${id}/deployments`,
    3_000
  )
  return (
    <Panel title="Deployments" description="The last eight deployments.">
      {error && <p className="text-destructive">{error}</p>}
      {!value && !error && <LoadingLines lines={3} />}
      {value?.length === 0 && (
        <p className="text-muted-foreground">Nothing deployed yet.</p>
      )}
      {value?.map((deployment, index) => (
        <details
          key={`${deployment.started}-${index}`}
          open={index === 0}
          className="rounded-lg border p-3"
        >
          <summary className="cursor-pointer">
            <span
              className={
                deployment.status === "error" ? "text-destructive" : ""
              }
            >
              {deployment.status === "running"
                ? "Running"
                : deployment.status === "done"
                  ? "Done"
                  : "Failed"}
            </span>
            <span className="text-muted-foreground">
              {" · "}
              {new Date(deployment.started * 1000).toLocaleString()}
              {deployment.finished
                ? ` · ${deployment.finished - deployment.started}s`
                : ""}
            </span>
          </summary>
          <pre className={`mt-3 ${output}`}>{deployment.log}</pre>
        </details>
      ))}
    </Panel>
  )
}

function Logs({ id }: { id: string }) {
  const { value, error, load } = usePoll<{ logs: string }>(
    `services/${id}/logs`,
    5_000
  )
  return (
    <Panel
      title="Logs"
      description="Last 200 lines, refreshed every 5 seconds."
    >
      <Button variant="outline" className="w-fit" onClick={() => void load()}>
        Refresh
      </Button>
      {error ? (
        <p className="text-muted-foreground">{error}</p>
      ) : !value ? (
        <LoadingLines />
      ) : (
        <pre className={output}>{value?.logs || "No output yet."}</pre>
      )}
    </Panel>
  )
}

function Usage({ id }: { id: string }) {
  const { value, error } = usePoll<ContainerStats>(
    `services/${id}/stats`,
    5_000
  )
  if (error)
    return (
      <Panel title="Monitoring">
        <p className="text-muted-foreground">{error}</p>
      </Panel>
    )
  const rows = [
    ["CPU", value?.CPUPerc],
    ["Memory", value?.MemUsage],
    ["Memory of limit", value?.MemPerc],
    ["Network in / out", value?.NetIO],
    ["Disk read / write", value?.BlockIO],
    ["Processes", value?.PIDs],
  ]
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map(([label, reading]) => (
        <Card key={label} className="rounded-xl">
          <CardContent className="grid gap-1">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono text-lg">{reading ?? "—"}</dd>
          </CardContent>
        </Card>
      ))}
    </dl>
  )
}

function lines(text: string) {
  return text.split("\n").filter((line) => line.trim())
}

function pair(line: string, separator: string) {
  const at = line.indexOf(separator)
  return at < 0
    ? [line.trim(), ""]
    : [line.slice(0, at).trim(), line.slice(at + 1)]
}

/** Address other services on the project network use to reach this one. */
function internalUrl(config: ServiceConfig) {
  const host = config.id
  const port = config.containerPort
  switch (config.template) {
    case "postgres": {
      const password =
        config.env.find((v) => v.key === "POSTGRES_PASSWORD")?.value ??
        "PASSWORD"
      return `postgres://postgres:${password}@${host}:${port}/postgres`
    }
    case "redis":
      return `redis://${host}:${port}`
    default:
      return `http://${host}:${port}`
  }
}

function Domains({
  config,
  data,
  busy,
  save,
}: {
  config: ServiceConfig
  data: Dashboard
  busy: boolean
  save: (next: Pick<ServiceConfig, "lanWeb" | "domain" | "internal">) => void
}) {
  const [lanWeb, setLanWeb] = useState(config.lanWeb)
  const [internal, setInternal] = useState(config.internal)
  const [domain, setDomain] = useState(config.domain)
  const generated = data.domainSuffix
    ? `${config.id}${data.domainSuffix}`
    : null
  const name = domain.trim() || generated
  const changed =
    lanWeb !== config.lanWeb ||
    internal !== config.internal ||
    domain.trim() !== config.domain
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        save({ lanWeb, internal, domain: domain.trim() })
      }}
    >
      {data.lanHost && (
        <label className="flex items-start gap-2">
          <Switch checked={lanWeb} onCheckedChange={setLanWeb} />
          <span className="grid gap-0.5">
            Publish on the local network
            <span className="text-muted-foreground">
              Lets phones and computers on your Wi-Fi open this service.
            </span>
          </span>
        </label>
      )}
      {data.domainSuffix && (
        <Field data-disabled={!lanWeb || undefined}>
          <FieldLabel htmlFor="domain">Domain</FieldLabel>
          <Input
            id="domain"
            className="font-mono"
            value={domain}
            disabled={!lanWeb}
            placeholder={generated ?? ""}
            pattern="[a-z0-9]([a-z0-9\-\.]*[a-z0-9])?\.[a-z0-9\-]+"
            title="A name like files.local or app.example.com"
            onChange={(event) => setDomain(event.target.value.toLowerCase())}
          />
          <FieldDescription>
            Use a .local name like files.local, or a real domain like
            app.example.com (point its DNS at this Pi). Leave blank for{" "}
            {generated}.
            {lanWeb && name && (
              <>
                {" "}
                Opens at{" "}
                <code>
                  {data.https ? "https" : "http"}://{name}
                </code>
                .
              </>
            )}
          </FieldDescription>
        </Field>
      )}
      <label className="flex items-start gap-2">
        <Switch checked={internal} onCheckedChange={setInternal} />
        <span className="grid gap-0.5">
          Internal network
          <span className="text-muted-foreground">
            Other services in “{config.project}” with this on can reach it at{" "}
            <code>{internalUrl(config)}</code>.
          </span>
        </span>
      </label>
      <Button type="submit" className="w-fit" disabled={busy || !changed}>
        Save
      </Button>
      <p className="text-xs text-muted-foreground">
        Redeploy after saving to apply changes.
      </p>
    </form>
  )
}

function RunCommand({
  config,
  busy,
  save,
}: {
  config: ServiceConfig
  busy: boolean
  save: (command: string) => void
}) {
  const [command, setCommand] = useState(config.command)
  const ports =
    config.port && config.containerPort
      ? ` -p 127.0.0.1:${config.port}:${config.containerPort}`
      : ""
  const base = `docker run -d --name dokplaypi-${config.id} --restart unless-stopped --memory ${config.memory}m${ports} --env-file .env ${config.image}`
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        save(command.trim())
      }}
    >
      <Alert>
        <AlertDescription>
          Changing the default command may stop the app from starting and can
          affect logs and monitoring. Change it carefully and test after
          deploying. It replaces the image’s CMD; quotes work, but pipes,
          variables and && do not — use <code>sh -c '…'</code> for those.
        </AlertDescription>
      </Alert>
      <Field>
        <FieldLabel htmlFor="run-command">Custom command</FieldLabel>
        <Input
          id="run-command"
          className="font-mono"
          value={command}
          maxLength={1000}
          placeholder="Leave blank to use the image’s default command"
          onChange={(event) => setCommand(event.target.value)}
        />
        <FieldDescription className="font-mono break-all">
          {command.trim()
            ? `${base} ${command.trim()}`
            : `Default command (${base})`}
        </FieldDescription>
      </Field>
      <div className="flex gap-2">
        <Button
          type="submit"
          disabled={busy || command.trim() === config.command}
        >
          Save
        </Button>
        {config.command && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setCommand("")
              save("")
            }}
          >
            Reset to default
          </Button>
        )}
      </div>
    </form>
  )
}

function Settings({
  config,
  data,
  busy,
  save,
}: {
  config: ServiceConfig
  data: Dashboard
  busy: boolean
  save: (next: ServiceConfig) => void
}) {
  const template = config.template
  const dlna = template === "readymedia"
  const [build, setBuild] = useState(config.build)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const text = (name: string) => String(form.get(name) ?? "").trim()
    save({
      ...config,
      name: text("name"),
      project: text("project"),
      image: build === "image" && !template ? text("image") : config.image,
      build,
      repository: build === "image" ? "" : text("repository"),
      dockerfile:
        build === "dockerfile" ? String(form.get("dockerfile") ?? "") : "",
      tags: text("tags").split(","),
      memory: Number(text("memory")),
      port: dlna ? config.port : Number(text("port")),
      containerPort: template
        ? config.containerPort
        : Number(text("containerPort")),
      lanWeb: config.lanWeb,
      internal: config.internal,
      domain: config.domain,
      upstreamDns: text("upstreamDns") || null,
    })
  }
  const input = (
    name: string,
    label: string,
    props: React.ComponentProps<typeof Input>,
    hint?: string
  ) => (
    <Field>
      <FieldLabel htmlFor={name}>{label}</FieldLabel>
      <Input id={name} name={name} required {...props} />
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
  return (
    <form onSubmit={submit}>
      <FieldGroup>
        {template ? (
          <p className="text-muted-foreground">
            Template image: <code>{config.image}</code>
          </p>
        ) : (
          <BuildFields build={build} setBuild={setBuild} config={config} />
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {input("name", "Name", {
            defaultValue: config.name,
            maxLength: 48,
          })}
          <Field>
            <FieldLabel htmlFor="project">Project</FieldLabel>
            <Choice
              id="project"
              name="project"
              defaultValue={config.project}
              options={data.projects.map((project) => ({
                value: project,
                label: project,
              }))}
            />
          </Field>
          {input(
            "tags",
            "Tags",
            { defaultValue: config.tags.join(", "), required: false },
            "Separate tags with commas."
          )}
          {input("memory", "RAM limit (MiB)", {
            type: "number",
            min: 16,
            max: 256,
            defaultValue: config.memory,
          })}
          {!dlna &&
            input(
              "port",
              "Published port",
              {
                type: "number",
                min: 0,
                max: 65535,
                defaultValue: config.port,
              },
              "Use 1024 or higher, or 0 to publish nothing."
            )}
          {!template &&
            input(
              "containerPort",
              "Container port",
              {
                type: "number",
                min: 1,
                max: 65535,
                defaultValue: config.containerPort,
              },
              "The port the app listens on."
            )}
          {template === "pihole" &&
            input(
              "upstreamDns",
              "Upstream DNS IP",
              {
                defaultValue: config.upstreamDns ?? "",
                required: false,
              },
              "Leave blank for Pi-hole’s default."
            )}
        </div>
        <Button type="submit" className="w-fit" disabled={busy}>
          Save
        </Button>
      </FieldGroup>
    </form>
  )
}

export function ServiceView({
  service,
  data,
  busy,
  run,
}: {
  service: Service
  data: Dashboard
  busy: boolean
  run: Run
}) {
  const { id, state, template } = service
  const [tab, setTab] = useState(() => takeRequestedTab("general"))
  const [config, setConfig] = useState<ServiceConfig>()
  const [version, setVersion] = useState(0)
  const [loadError, setLoadError] = useState("")

  useEffect(() => {
    api<ServiceConfig>(`services/${id}`).then(
      (result) => {
        setConfig(result)
        setLoadError("")
      },
      (error) => setLoadError(errorMessage(error))
    )
  }, [id, version])

  const deploying = service.lastDeploy === "running"
  const running = state === "running"
  const locked = busy || deploying || Boolean(data.engineError)
  const hasLogin = template === "pihole" || template === "filebrowser"
  const path =
    template === "pihole"
      ? "/admin/"
      : template === "qdrant"
        ? "/dashboard"
        : "/"
  const database = ["postgres", "libsql", "redis", "qdrant"].includes(
    template ?? ""
  )
  const url =
    running &&
    data.lanHost &&
    service.lanPort &&
    template !== "readymedia" &&
    !database
      ? data.domainSuffix
        ? `${data.https ? "https" : "http"}://${service.domain || `${service.id}${data.domainSuffix}`}${path}`
        : `http://${data.lanHost}:${service.lanPort}${path}`
      : null

  const deployed = Boolean(state)

  async function save(next: ServiceConfig) {
    if (await run(`services/${id}`, "PUT", next)) {
      toast.success("Settings saved", {
        description: deployed ? "Redeploy to apply them." : undefined,
      })
      setVersion((current) => current + 1)
    }
  }

  async function deploy(credentials?: DeployCredentials) {
    if (await run(`services/${id}/deploy`, "POST", credentials)) {
      toast.info(`Deploying ${service.name}`, {
        description: "Follow the progress in Deployments.",
      })
      setTab("deployments")
    }
  }

  function saveEnv(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = String(new FormData(event.currentTarget).get("env"))
    void save({
      ...config!,
      env: lines(text)
        .filter((line) => !line.trim().startsWith("#"))
        .map((line) => {
          const [key, value] = pair(line, "=")
          return { key, value }
        }),
    })
  }

  function saveVolumes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = String(new FormData(event.currentTarget).get("volumes"))
    void save({
      ...config!,
      volumes: lines(text).map((line) => {
        const [name, path] = pair(line, ":")
        return { name, path: path.trim() }
      }),
    })
  }

  const tabs = [
    ["general", "General"],
    ["environment", "Environment"],
    ...(template ? [] : [["volumes", "Volumes"]]),
    ["deployments", "Deployments"],
    ["logs", "Logs"],
    ["terminal", "Terminal"],
    ["monitoring", "Monitoring"],
    ...(template === "readymedia" ? [] : [["domains", "Domains"]]),
    ["advanced", "Advanced"],
    ["schedules", "Schedules"],
  ]

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <AppIcon image={service.image} className="size-10" />
        <div className="mr-auto grid min-w-0 gap-1">
          <h1 className="text-2xl font-semibold tracking-tight break-words">
            {service.name}
          </h1>
          <p className="font-mono text-xs break-all text-muted-foreground">
            {service.image}
          </p>
          <Status service={service} />
        </div>
        {url && (
          <Button
            variant="outline"
            nativeButton={false}
            render={<a href={url} target="_blank" rel="noreferrer" />}
          >
            Open app <RiArrowRightUpLine data-icon="inline-end" />
          </Button>
        )}
      </div>

      {service.pending && (
        <Alert>
          <AlertDescription>
            Saved changes are not live yet. Redeploy to apply them.
          </AlertDescription>
        </Alert>
      )}
      {loadError && <p className="text-destructive">{loadError}</p>}

      <Tabs
        value={tab}
        onValueChange={(next) => {
          setTab(next)
        }}
        className="min-w-0 gap-4"
      >
        <div className="[scrollbar-width:none] overflow-x-auto overflow-y-hidden border-b pb-[5px]">
          <TabsList variant="line">
            {tabs.map(([value, label]) => (
              <TabsTrigger key={value} value={value} className="px-3">
                {label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value="general" className="grid gap-4">
          <Panel title="Deploy">
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={locked || !data.memoryLimits}
                onClick={() => void deploy()}
              >
                <RiRocketLine data-icon="inline-start" />
                {state ? "Redeploy" : "Deploy"}
              </Button>
              {state && (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() =>
                    void run(
                      `services/${id}/${running ? "stop" : "start"}`,
                      "POST"
                    )
                  }
                >
                  {running ? (
                    <RiStopLine data-icon="inline-start" />
                  ) : (
                    <RiPlayLine data-icon="inline-start" />
                  )}
                  {running ? "Stop" : "Start"}
                </Button>
              )}
              {running && (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => void run(`services/${id}/restart`, "POST")}
                >
                  <RiRefreshLine data-icon="inline-start" /> Restart
                </Button>
              )}
            </div>
            {running && service.loopbackPort && !url && (
              <code className="text-xs break-all text-muted-foreground">
                ssh -N -L {service.loopbackPort}:127.0.0.1:
                {service.loopbackPort} {data.host.hostname}.local
              </code>
            )}
          </Panel>
          {config?.internal && (
            <Panel
              title="Internal network"
              description={`Use this from other services in “${config.project}” that also have Internal network on.${service.pending ? " Redeploy to apply." : ""}`}
            >
              <code className="rounded-md bg-muted p-3 text-xs break-all">
                {internalUrl(config)}
              </code>
            </Panel>
          )}
          {database && config && (
            <Panel
              title="Connection"
              description={
                service.lanWeb
                  ? "Reachable from your network."
                  : "Bound to the Pi only. Turn on LAN publishing in Settings, or use an SSH tunnel."
              }
            >
              <code className="rounded-md bg-muted p-3 text-xs break-all">
                {template === "postgres"
                  ? `postgres://postgres:${config.env.find((v) => v.key === "POSTGRES_PASSWORD")?.value ?? "PASSWORD"}@${data.lanHost ?? "127.0.0.1"}:${config.port}/postgres`
                  : template === "qdrant"
                    ? `http://${data.lanHost ?? "127.0.0.1"}:${config.port}  (dashboard at /dashboard)`
                    : template === "redis"
                      ? `redis://${data.lanHost ?? "127.0.0.1"}:${config.port}`
                      : `http://${data.lanHost ?? "127.0.0.1"}:${config.port}`}
              </code>
            </Panel>
          )}
          <Panel title="Settings">
            {!config && !loadError && <LoadingPanel />}
            {config && (
              <Settings
                key={version}
                config={config}
                data={data}
                busy={locked}
                save={(next) => void save(next)}
              />
            )}
          </Panel>
          {hasLogin && (
            <Panel
              title="App login"
              description="Set the login and deploy in one step. It is not stored by Dokplaypi."
            >
              <div className="max-w-md">
                <DeployForm
                  template={template}
                  busy={locked || !data.memoryLimits}
                  deploy={(credentials) => void deploy(credentials)}
                />
              </div>
            </Panel>
          )}
          <Panel
            title="Delete service"
            description="Removes the container and these settings. Volumes and their data are kept."
          >
            <Button
              variant="destructive"
              className="w-fit"
              disabled={locked}
              onClick={async () => {
                if (
                  (await confirm({
                    title: `Delete ${service.name}?`,
                    description:
                      "This removes the container and its settings. Volumes and their data are kept.",
                    action: "Delete service",
                    destructive: true,
                  })) &&
                  (await run(`services/${id}`, "DELETE"))
                )
                  go("project", service.project)
              }}
            >
              Delete service
            </Button>
          </Panel>
        </TabsContent>

        <TabsContent value="environment">
          <Panel
            title="Environment variables"
            description="One KEY=value per line. Stored on the Pi and visible to Docker administrators."
          >
            {config && (
              <form key={version} onSubmit={saveEnv} className="grid gap-3">
                <textarea
                  name="env"
                  aria-label="Environment variables"
                  className={textarea}
                  spellCheck={false}
                  defaultValue={config.env
                    .map(({ key, value }) => `${key}=${value}`)
                    .join("\n")}
                />
                <Button type="submit" className="w-fit" disabled={locked}>
                  Save
                </Button>
              </form>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="volumes">
          <Panel
            title="Volumes"
            description="One name:/path per line, for example data:/data. Named Docker volumes keep data across redeploys."
          >
            {config && (
              <form key={version} onSubmit={saveVolumes} className="grid gap-3">
                <textarea
                  name="volumes"
                  aria-label="Volumes"
                  className={textarea}
                  spellCheck={false}
                  defaultValue={config.volumes
                    .map(({ name, path }) => `${name}:${path}`)
                    .join("\n")}
                />
                <Button type="submit" className="w-fit" disabled={locked}>
                  Save
                </Button>
              </form>
            )}
          </Panel>
        </TabsContent>

        <TabsContent value="deployments">
          <Deployments id={id} />
        </TabsContent>
        <TabsContent value="domains" className="grid gap-4">
          {!config && !loadError && <LoadingPanel />}
          {config && (
            <Panel
              title="Domains"
              description="How this service is reached on your network and by other services."
            >
              <Domains
                key={version}
                config={config}
                data={data}
                busy={locked}
                save={(next) => void save({ ...config, ...next })}
              />
            </Panel>
          )}
        </TabsContent>
        <TabsContent value="advanced" className="grid gap-4">
          {!config && !loadError && <LoadingPanel />}
          {config && (
            <Panel
              title="Run command"
              description="Override the command the container starts with."
            >
              <RunCommand
                key={version}
                config={config}
                busy={locked}
                save={(command) => void save({ ...config, command })}
              />
            </Panel>
          )}
        </TabsContent>
        <TabsContent value="schedules">
          <Schedules data={data} service={service.id} />
        </TabsContent>
        <TabsContent value="logs">
          <Logs id={id} />
        </TabsContent>
        <TabsContent value="terminal">
          <Panel
            title="Terminal"
            description="A shell inside this container. Images without a shell cannot open one."
          >
            {running ? (
              <Suspense fallback={<LoadingLines lines={4} />}>
                <Terminal container={`dokplaypi-${id}`} />
              </Suspense>
            ) : (
              <p className="text-muted-foreground">
                Start the service to open a terminal.
              </p>
            )}
          </Panel>
        </TabsContent>
        <TabsContent value="monitoring">
          <Usage id={id} />
        </TabsContent>
      </Tabs>
    </>
  )
}
