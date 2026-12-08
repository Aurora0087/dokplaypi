import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { confirm } from "@/components/confirm"
import { LoadingCards, LoadingLines } from "@/components/loading"
import { AppIcon } from "@/components/app-icon"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { api, errorMessage, type DockerContainer } from "@/lib/api"
import type { Run } from "@/lib/route"

const Terminal = lazy(() => import("@/components/terminal"))

type View = { name: string; what: "logs" | "config" | "terminal" }

export function DockerView({ busy, run }: { busy: boolean; run: Run }) {
  const [containers, setContainers] = useState<DockerContainer[]>()
  const [error, setError] = useState("")
  const [view, setView] = useState<View>()
  const [output, setOutput] = useState("")

  const load = useCallback(async () => {
    try {
      setContainers(await api<DockerContainer[]>("containers"))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [])

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0)
    const timer = window.setInterval(() => {
      if (!document.hidden) void load()
    }, 10_000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [load])

  async function show(name: string, what: View["what"]) {
    setView({ name, what })
    setOutput("Loading…")
    if (what === "terminal") return
    try {
      const reply = await api<{ output: string }>(`containers/${name}/${what}`)
      setOutput(reply.output || "No output yet.")
    } catch (error) {
      setOutput(errorMessage(error))
    }
  }

  async function operate(name: string, action: string) {
    await run(`containers/${name}/${action}`, "POST")
    await load()
  }

  return (
    <>
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Docker</h1>
        <p className="text-sm text-muted-foreground">
          Every container on this Pi, including ones made outside Dokplaypi.
        </p>
      </div>
      {error && <p className="text-destructive">{error}</p>}
      {!containers && !error && <LoadingCards count={3} />}
      {containers?.length === 0 && (
        <p className="text-muted-foreground">No containers.</p>
      )}
      <div className="grid gap-3">
        {containers?.map((container) => {
          const running = container.State === "running"
          const name = container.Names
          return (
            <Card key={container.ID} className="rounded-xl">
              <CardContent className="grid gap-3">
                <div className="flex flex-wrap items-start gap-3">
                  <AppIcon image={container.Image} className="size-8" />
                  <div className="mr-auto grid min-w-0 gap-0.5">
                    <strong className="break-all">{name}</strong>
                    <span className="font-mono break-all text-muted-foreground">
                      {container.Image}
                    </span>
                    <span className="break-all text-muted-foreground">
                      {container.Status}
                      {container.Ports && ` · ${container.Ports}`}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => show(name, "logs")}>
                    Logs
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => show(name, "config")}
                  >
                    Config
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!running}
                    onClick={() => show(name, "terminal")}
                  >
                    Terminal
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={async () => {
                      if (
                        !running ||
                        (await confirm({
                          title: `Stop ${name}?`,
                          description:
                            "Anything using this container stops working until it is started again.",
                          action: "Stop container",
                          destructive: true,
                        }))
                      )
                        void operate(name, running ? "stop" : "start")
                    }}
                  >
                    {running ? "Stop" : "Start"}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy || !running}
                    onClick={() => void operate(name, "restart")}
                  >
                    Restart
                  </Button>
                </div>
              </CardContent>
            </Card>
          )
        })}
      </div>
      <Sheet
        open={Boolean(view)}
        onOpenChange={(open) => !open && setView(undefined)}
      >
        {view && (
          <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-2xl">
            <SheetHeader>
              <SheetTitle className="capitalize">{view.what}</SheetTitle>
              <SheetDescription className="break-all">
                {view.name}
              </SheetDescription>
            </SheetHeader>
            <div className="min-w-0 px-4 pb-4">
              {view.what === "terminal" ? (
                <Suspense fallback={<LoadingLines lines={4} />}>
                  <Terminal container={view.name} />
                </Suspense>
              ) : output === "Loading…" ? (
                <LoadingLines />
              ) : (
                <pre className="overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-all whitespace-pre-wrap">
                  {output}
                </pre>
              )}
            </div>
          </SheetContent>
        )}
      </Sheet>
    </>
  )
}
