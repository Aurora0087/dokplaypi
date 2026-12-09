import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { toast } from "@/components/ui/toast"
import { RiMoonLine, RiSunLine } from "@remixicon/react"
import { AppSidebar, pages, type Page } from "@/components/app-sidebar"
import { DockerView } from "@/components/docker"
import { Sessions } from "@/components/sessions"
import { Tip } from "@/components/tip"
import { LoadingCards, LoadingPage } from "@/components/loading"
import { ServerClock } from "@/components/server-clock"
import { Schedules } from "@/components/schedules"
import { Profile } from "@/components/profile"
import { Home } from "@/components/home"
import { Certificates } from "@/components/certificates"
import { setBusySignal } from "@/lib/busy"
import { LoginForm } from "@/components/login-form"
import { confirm } from "@/components/confirm"

const sidebarOpen = !document.cookie.includes("sidebar_state=false")
import type { Sample } from "@/components/monitoring"
import { ProjectList, ProjectView } from "@/components/projects"
import { ServerSettings } from "@/components/server-settings"
import { ServiceView } from "@/components/service"
import { useTheme } from "@/components/theme-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import {
  api,
  ApiError,
  errorMessage,
  type Dashboard,
  type Session,
} from "@/lib/api"
import { go, useRoute, type Run } from "@/lib/route"

const Monitoring = lazy(() => import("@/components/monitoring"))

function Workspace({
  email,
  sessionChanged,
}: {
  email: string
  sessionChanged: () => Promise<void>
}) {
  const { setTheme } = useTheme()
  const [view, id] = useRoute()
  const [data, setData] = useState<Dashboard>()
  const [samples, setSamples] = useState<Sample[]>([])
  const [busy, setBusy] = useState(false)
  const [connection, setConnection] = useState("")

  const fail = useCallback(
    async (error: unknown, report: (message: string) => void) => {
      if (error instanceof ApiError && error.status === 401)
        await sessionChanged()
      else report(errorMessage(error))
    },
    [sessionChanged]
  )

  const refresh = useCallback(async () => {
    try {
      const result = await api<Dashboard>("dashboard")
      setData(result)
      setSamples((history) =>
        [...history, { ...result.host, time: Date.now() }].slice(-60)
      )
      setConnection("")
    } catch (error) {
      await fail(error, setConnection)
    }
  }, [fail])

  const deploying = data?.services.some((s) => s.lastDeploy === "running")

  useEffect(() => {
    let timer = 0
    let stopped = false
    // Waiting for each reply keeps slow requests from piling up on the Pi.
    async function tick() {
      if (!document.hidden) await refresh()
      if (!stopped) timer = window.setTimeout(tick, deploying ? 5_000 : 10_000)
    }
    timer = window.setTimeout(tick, 0)
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [refresh, deploying])

  /** Performs a change, reports its failure, and reloads the dashboard. */
  const run: Run = async (path, method, body) => {
    setBusy(true)
    setBusySignal(true)
    try {
      return { result: await api(path, method, body) }
    } catch (error) {
      await fail(error, (message) =>
        toast.error("Action failed", { description: message })
      )
      return null
    } finally {
      await refresh()
      setBusy(false)
      setBusySignal(false)
    }
  }

  const page: Page = pages.find((item) => item === view) ?? "home"
  const service =
    view === "service" ? data?.services.find((s) => s.id === id) : undefined
  const project = view === "project" ? id : service?.project

  return (
    <SidebarProvider defaultOpen={sidebarOpen}>
      <AppSidebar
        email={email}
        page={page}
        navigate={(next) => go(next)}
        signOut={async () => {
          const ok = await confirm({
            title: "Sign out?",
            description:
              "You will need to sign in again to manage this server.",
            action: "Sign out",
            destructive: true,
          })
          if (ok) await run("logout", "POST").then(sessionChanged)
        }}
      />
      <SidebarInset className="workspace min-w-0 font-sans">
        <header className="sticky top-0 z-30 flex min-h-14 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur-md sm:px-6">
          <Tip label="Toggle sidebar">
            <SidebarTrigger />
          </Tip>
          <nav
            aria-label="Breadcrumb"
            className="flex min-w-0 items-center gap-2 text-sm"
          >
            <button
              className="text-muted-foreground capitalize hover:text-foreground"
              onClick={() => go(page)}
            >
              {page === "settings"
                ? "Server"
                : page === "schedules"
                  ? "Scheduled tasks"
                  : page}
            </button>
            {project && (
              <>
                <span className="text-muted-foreground">/</span>
                <button
                  className="truncate hover:underline"
                  onClick={() => go("project", project)}
                >
                  {project}
                </button>
              </>
            )}
            {service && (
              <>
                <span className="text-muted-foreground">/</span>
                <span className="truncate font-medium">{service.name}</span>
              </>
            )}
          </nav>
          <span className="ml-auto" />
          {data && <ServerClock data={data} />}
          <Tip label="Toggle theme">
            <Button
              size="icon"
              variant="ghost"

              aria-label="Toggle theme"
              onClick={() =>
                setTheme(
                  document.documentElement.classList.contains("dark")
                    ? "light"
                    : "dark"
                )
              }
            >
              <RiMoonLine className="dark:hidden" />
              <RiSunLine className="hidden dark:block" />
            </Button>
          </Tip>
        </header>
        <div className="mx-auto grid w-full max-w-[1600px] content-start gap-5 px-4 py-6 sm:px-8">
          {(connection ||
            data?.engineError ||
            (data && !data.memoryLimits)) && (
            <Alert>
              <AlertTitle>
                {connection
                  ? "Dashboard connection failed"
                  : data?.engineError
                    ? "Docker unavailable"
                    : "Container limits unavailable"}
              </AlertTitle>
              <AlertDescription>
                {connection ||
                  data?.engineError ||
                  "Enable memory and swap accounting before deploying."}
              </AlertDescription>
            </Alert>
          )}

          {!data ? (
            <LoadingPage />
          ) : view === "monitoring" ? (
            <Suspense fallback={<LoadingCards count={2} />}>
              <div className="grid gap-1">
                <h1 className="text-2xl font-semibold tracking-tight">
                  Monitoring
                </h1>
                <p className="text-sm text-muted-foreground">
                  Live usage of this Pi, sampled every 10 seconds while the
                  dashboard is open.
                </p>
              </div>
              <Monitoring samples={samples} />
            </Suspense>
          ) : view === "home" || view === "" ? (
            <Home data={data} email={email} />
          ) : view === "docker" ? (
            <DockerView busy={busy} run={run} />
          ) : view === "schedules" ? (
            <Schedules data={data} />
          ) : view === "profile" ? (
            <Profile email={email} changed={sessionChanged} />
          ) : view === "certificates" ? (
            <Certificates />
          ) : view === "sessions" ? (
            <Sessions email={email} signedOut={sessionChanged} />
          ) : view === "settings" ? (
            <ServerSettings data={data} busy={busy} run={run} />
          ) : view === "service" ? (
            service ? (
              <ServiceView
                key={service.id}
                service={service}
                data={data}
                busy={busy}
                run={run}
              />
            ) : (
              <p className="text-muted-foreground">Service not found.</p>
            )
          ) : view === "project" && data.projects.includes(id) ? (
            <ProjectView key={id} name={id} data={data} busy={busy} run={run} />
          ) : (
            <ProjectList data={data} busy={busy} run={run} />
          )}
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

export default function App() {
  const [session, setSession] = useState<Session>()
  const [error, setError] = useState("")
  const refreshSession = useCallback(async () => {
    try {
      setSession(await api<Session>("session"))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => void refreshSession(), 0)
    return () => window.clearTimeout(timer)
  }, [refreshSession])
  if (error)
    return (
      <main className="grid min-h-svh place-items-center p-6">
        <Alert className="max-w-md">
          <AlertTitle>Cannot reach Dokplaypi</AlertTitle>
          <AlertDescription>
            {error}
            <Button variant="outline" onClick={() => void refreshSession()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </main>
    )
  if (!session)
    return (
      <main className="grid min-h-svh place-items-center p-6">
        <div
          role="status"
          aria-label="Connecting"
          className="grid w-full max-w-sm gap-3"
        >
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </main>
    )
  if (!session.authenticated)
    return <LoginForm session={session} onSignedIn={refreshSession} />
  return (
    <Workspace email={session.email ?? ""} sessionChanged={refreshSession} />
  )
}
