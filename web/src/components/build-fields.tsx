import { Choice } from "@/components/choice"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { buildTypes, type BuildType, type ServiceConfig } from "@/lib/api"

export function BuildFields({
  build,
  setBuild,
  config,
}: {
  build: BuildType
  setBuild: (build: BuildType) => void
  config?: ServiceConfig
}) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="build">Build type</FieldLabel>
        <Choice
          id="build"
          name="build"
          value={build}
          onValueChange={(next) => setBuild(next as BuildType)}
          options={buildTypes.map(({ value, label }) => ({ value, label }))}
        />
        {build !== "image" && (
          <FieldDescription>
            Builds run on the Pi without a memory limit. Keep them small, or use
            a prebuilt image.
          </FieldDescription>
        )}
      </Field>
      {build === "image" ? (
        <Field>
          <FieldLabel htmlFor="image">Docker image</FieldLabel>
          <Input
            id="image"
            name="image"
            placeholder="redis:alpine"
            defaultValue={config?.build === "image" ? config.image : ""}
            required
          />
        </Field>
      ) : (
        <Field>
          <FieldLabel htmlFor="repository">Git repository</FieldLabel>
          <Input
            id="repository"
            name="repository"
            placeholder="https://github.com/user/repo.git#main"
            defaultValue={config?.repository}
            required={build !== "dockerfile"}
          />
          <FieldDescription>
            Public repositories only. Add #branch or #branch:folder to pick what
            is used.{" "}
            {build === "railpack" &&
              "Railpack starts a temporary BuildKit container during the build."}
            {build === "nixpacks" && "Nixpacks must be installed on the Pi."}
          </FieldDescription>
        </Field>
      )}
      {build === "dockerfile" && (
        <Field>
          <FieldLabel htmlFor="dockerfile">Dockerfile</FieldLabel>
          <textarea
            id="dockerfile"
            name="dockerfile"
            spellCheck={false}
            defaultValue={config?.dockerfile}
            placeholder={
              "FROM nginx:alpine\nRUN echo hello > /usr/share/nginx/html/index.html"
            }
            className="min-h-32 w-full rounded-md border bg-transparent p-2 font-mono text-xs"
          />
          <FieldDescription>
            Used when no repository is set. A repository uses its own
            Dockerfile.
          </FieldDescription>
        </Field>
      )}
    </>
  )
}
