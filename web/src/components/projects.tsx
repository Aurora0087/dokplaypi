import { useState, type FormEvent } from "react"
import { confirm } from "@/components/confirm"
import { RiAddLine, RiDeleteBinLine, RiFolder3Line } from "@remixicon/react"
import { ProjectSettings } from "@/components/project-settings"
import { AppIcon } from "@/components/app-icon"
import { BuildFields } from "@/components/build-fields"
import { Tags, TagFilter } from "@/components/tags"
import { Status } from "@/components/status"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import type { BuildType, Dashboard } from "@/lib/api"
import { go, type Run } from "@/lib/route"

type Props = { data: Dashboard; busy: boolean; run: Run }

function Heading({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="grid min-w-0 gap-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words">
          {title}
        </h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  )
}

export function ProjectList({ data, busy, run }: Props) {
  const [name, setName] = useState("")
  const [tag, setTag] = useState("")
  const tagsOf = (project: string) => [
    ...new Set(
      data.services.filter((s) => s.project === project).flatMap((s) => s.tags)
    ),
  ]
  const [open, setOpen] = useState(false)
  const trimmed = name.trim()
  const taken = data.projects.some(
    (project) => project.toLowerCase() === trimmed.toLowerCase()
  )
  async function create(event: FormEvent) {
    event.preventDefault()
    if (taken || !trimmed) return
    if (await run("projects", "POST", { name: trimmed })) {
      setName("")
      setOpen(false)
      go("project", trimmed)
    }
  }
  return (
    <>
      <Heading
        title="Projects"
        description="Group the services running on this Pi."
      >
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button />}>
            <RiAddLine data-icon="inline-start" /> Create project
          </DialogTrigger>
          <DialogContent className="sm:max-w-sm">
            <form onSubmit={create} className="grid gap-4">
              <DialogHeader>
                <DialogTitle>Create project</DialogTitle>
                <DialogDescription>
                  Projects group services. Services in one project can talk over
                  its internal network.
                </DialogDescription>
              </DialogHeader>
              <Field data-invalid={taken || undefined}>
                <FieldLabel htmlFor="project-name">Project name</FieldLabel>
                <Input
                  id="project-name"
                  autoFocus
                  placeholder="my-project"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={48}
                  aria-invalid={taken || undefined}
                  required
                />
                {taken && (
                  <FieldError>
                    A project with this name already exists.
                  </FieldError>
                )}
              </Field>
              <DialogFooter>
                <DialogClose
                  render={<Button variant="outline" type="button" />}
                >
                  Cancel
                </DialogClose>
                <Button type="submit" disabled={busy || taken || !trimmed}>
                  Create
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </Heading>
      <TagFilter
        tags={data.services.flatMap((s) => s.tags)}
        selected={tag}
        select={setTag}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.projects
          .filter((p) => !tag || tagsOf(p).includes(tag))
          .map((project) => {
            const services = data.services.filter((s) => s.project === project)
            const running = services.filter((s) => s.state === "running").length
            return (
              <button
                key={project}
                className="rounded-xl text-left"
                onClick={() => go("project", project)}
              >
                <Card className="h-full rounded-xl ring-foreground/25 transition-colors hover:bg-muted hover:ring-foreground/45">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <RiFolder3Line className="size-4 shrink-0" />
                      <span className="truncate">{project}</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Tags tags={tagsOf(project)} />
                  </CardContent>
                  <CardFooter className="text-muted-foreground">
                    {services.length} service{services.length === 1 ? "" : "s"},{" "}
                    {running} running
                  </CardFooter>
                </Card>
              </button>
            )
          })}
      </div>
      {!data.projects.length && (
        <p className="text-sm text-muted-foreground">
          Create a project to add your first service.
        </p>
      )}
    </>
  )
}

export function ProjectView({
  name,
  data,
  busy,
  run,
}: Props & { name: string }) {
  const [creating, setCreating] = useState<"application" | "template">()
  const services = data.services.filter((s) => s.project === name)
  const [tag, setTag] = useState("")
  const [build, setBuild] = useState<BuildType>("image")
  const shown = services.filter((s) => !tag || s.tags.includes(tag))

  async function create(body: object) {
    const reply = await run("services", "POST", { project: name, ...body })
    if (reply) go("service", (reply.result as { id: string }).id)
  }

  function createApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void create(Object.fromEntries(new FormData(event.currentTarget)))
  }

  return (
    <>
      <Heading title={name} description="Services in this project.">
        <ProjectSettings
          name={name}
          projects={data.projects}
          busy={busy}
          run={run}
        />
        {!services.length && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={async () => {
              if (
                (await confirm({
                  title: `Delete the project “${name}”?`,
                  action: "Delete project",
                  destructive: true,
                })) &&
                (await run(`projects/${encodeURIComponent(name)}`, "DELETE"))
              )
                go("projects")
            }}
          >
            <RiDeleteBinLine data-icon="inline-start" /> Delete project
          </Button>
        )}
        <Button variant="outline" onClick={() => setCreating("template")}>
          From template
        </Button>
        <Button onClick={() => setCreating("application")}>
          <RiAddLine data-icon="inline-start" /> Application
        </Button>
      </Heading>

      <TagFilter
        tags={services.flatMap((s) => s.tags)}
        selected={tag}
        select={setTag}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((service) => (
          <button
            key={service.id}
            className="rounded-xl text-left"
            onClick={() => go("service", service.id)}
          >
            <Card className="h-full rounded-xl ring-foreground/25 transition-colors hover:bg-muted hover:ring-foreground/45">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <AppIcon image={service.image} />
                  <span className="truncate">{service.name}</span>
                </CardTitle>
                <CardDescription className="truncate font-mono text-xs">
                  {service.image}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Tags tags={service.tags} />
              </CardContent>
              <CardFooter className="justify-between">
                <Status service={service} />
                <span className="text-xs text-muted-foreground">
                  {service.memory} MiB
                </span>
              </CardFooter>
            </Card>
          </button>
        ))}
      </div>
      {!services.length && (
        <p className="text-sm text-muted-foreground">
          No services yet. Add a Docker image as an application, or start from a
          template.
        </p>
      )}

      <Sheet
        open={Boolean(creating)}
        onOpenChange={(open) => !open && setCreating(undefined)}
      >
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>
              {creating === "template" ? "Templates" : "New application"}
            </SheetTitle>
            <SheetDescription>
              {creating === "template"
                ? "Apps sized for the Pi Zero 2 W."
                : "Use a prebuilt image that supports linux/arm64."}
            </SheetDescription>
          </SheetHeader>
          <div className="grid gap-3 px-4 pb-4">
            {creating === "application" && (
              <form onSubmit={createApplication}>
                <FieldGroup>
                  <Field>
                    <FieldLabel htmlFor="service-name">Name</FieldLabel>
                    <Input
                      id="service-name"
                      name="name"
                      maxLength={48}
                      required
                    />
                  </Field>
                  <BuildFields build={build} setBuild={setBuild} />
                  <Button type="submit" disabled={busy}>
                    Create application
                  </Button>
                </FieldGroup>
              </form>
            )}
            {creating === "template" &&
              data.templates.map((template) => {
                const added = data.services.some((s) => s.id === template.id)
                return (
                  <Card key={template.id} className="rounded-xl">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <AppIcon image={template.image} className="size-7" />
                        {template.name}
                      </CardTitle>
                      <CardDescription>{template.description}</CardDescription>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between gap-3">
                      <span className="text-xs text-muted-foreground">
                        {template.memory} MiB
                      </span>
                      <Button
                        variant="outline"
                        disabled={busy || added}
                        onClick={() => void create({ template: template.id })}
                      >
                        {added ? "Added" : "Add"}
                      </Button>
                    </CardContent>
                  </Card>
                )
              })}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
