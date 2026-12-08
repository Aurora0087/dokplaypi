import { useState, type FormEvent } from "react"
import { RiPencilLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { LoadingLines } from "@/components/loading"
import { api, errorMessage } from "@/lib/api"
import { go, type Run } from "@/lib/route"

interface Project {
  name: string
  env: { key: string; value: string }[]
}

/** Edit button + dialog: rename the project and set its shared variables. */
export function ProjectSettings({
  name,
  projects,
  busy,
  run,
}: {
  name: string
  projects: string[]
  busy: boolean
  run: Run
}) {
  const [open, setOpen] = useState(false)
  const [project, setProject] = useState<Project>()
  const [error, setError] = useState("")
  const [nextName, setNextName] = useState(name)
  const trimmed = nextName.trim()
  const taken =
    trimmed.toLowerCase() !== name.toLowerCase() &&
    projects.some((p) => p.toLowerCase() === trimmed.toLowerCase())

  async function load() {
    setProject(undefined)
    setError("")
    setNextName(name)
    try {
      setProject(await api<Project>(`projects/${encodeURIComponent(name)}`))
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = String(new FormData(event.currentTarget).get("env") ?? "")
    const env = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => {
        const at = line.indexOf("=")
        return at < 0
          ? { key: line, value: "" }
          : { key: line.slice(0, at).trim(), value: line.slice(at + 1) }
      })
    const reply = await run(`projects/${encodeURIComponent(name)}`, "PUT", {
      name: trimmed,
      env,
    })
    if (reply) {
      setOpen(false)
      if (trimmed !== name) go("project", trimmed)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void load()
      }}
    >
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true)
          void load()
        }}
      >
        <RiPencilLine data-icon="inline-start" /> Edit project
      </Button>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={save} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Edit project</DialogTitle>
            <DialogDescription>
              Shared variables reach every service in this project. A service
              that sets the same key keeps its own value. Redeploy services to
              apply changes.
            </DialogDescription>
          </DialogHeader>
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!project && !error && <LoadingLines lines={4} />}
          {project && (
            <>
              <Field data-invalid={taken || undefined}>
                <FieldLabel htmlFor="project-rename">Name</FieldLabel>
                <Input
                  id="project-rename"
                  value={nextName}
                  onChange={(event) => setNextName(event.target.value)}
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
              <Field>
                <FieldLabel htmlFor="project-env">
                  Shared environment variables
                </FieldLabel>
                <textarea
                  id="project-env"
                  name="env"
                  spellCheck={false}
                  placeholder={
                    "DATABASE_URL=postgres://db:5432/app\nTZ=Asia/Kolkata"
                  }
                  className="min-h-40 w-full rounded-md border bg-transparent p-3 font-mono text-xs"
                  defaultValue={project.env
                    .map(({ key, value }) => `${key}=${value}`)
                    .join("\n")}
                />
                <FieldDescription>One KEY=value per line.</FieldDescription>
              </Field>
            </>
          )}
          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>
              Cancel
            </DialogClose>
            <Button
              type="submit"
              disabled={busy || !project || taken || !trimmed}
            >
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
