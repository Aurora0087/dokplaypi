import { useState, type FormEvent } from "react"
import { toast } from "@/components/ui/toast"
import { RiPaletteLine } from "@remixicon/react"
import { BrandMark } from "@/components/brand-mark"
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
  applyBranding,
  defaults,
  useBranding,
  type Branding,
} from "@/lib/branding"
import type { Run } from "@/lib/route"

function readImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function Whitelabel({ busy, run }: { busy: boolean; run: Run }) {
  const branding = useBranding()
  const [logo, setLogo] = useState(branding.logo)
  const [color, setColor] = useState(branding.color)

  async function save(next: Branding) {
    if (await run("branding", "PUT", next)) {
      applyBranding(next)
      toast.success("Branding saved")
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    void save({
      name: String(form.get("name")).trim(),
      tagline: String(form.get("tagline")).trim(),
      color,
      logo,
    })
  }

  return (
    <Card className="rounded-xl">
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2 text-base">
          <RiPaletteLine className="size-4" /> Whitelabeling
        </CardTitle>
        <CardDescription>
          Change the name, logo, tagline and brand color shown in the dashboard,
          sign-in page and browser tab.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit}>
          <FieldGroup>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="brand-name">App name</FieldLabel>
                <Input
                  id="brand-name"
                  name="name"
                  maxLength={32}
                  defaultValue={branding.name}
                  placeholder={defaults.name}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="brand-tagline">Sign-in tagline</FieldLabel>
                <Input
                  id="brand-tagline"
                  name="tagline"
                  maxLength={80}
                  defaultValue={branding.tagline}
                  placeholder={defaults.tagline}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="brand-color">Brand color</FieldLabel>
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label="Pick brand color"
                    value={color}
                    onChange={(event) => setColor(event.target.value)}
                    className="h-8 w-10 shrink-0 cursor-pointer rounded-md border bg-transparent"
                  />
                  <Input
                    id="brand-color"
                    value={color}
                    onChange={(event) => setColor(event.target.value)}
                    pattern="#[0-9a-fA-F]{6}"
                    className="font-mono"
                  />
                </div>
              </Field>
              <Field>
                <FieldLabel htmlFor="brand-logo">Logo</FieldLabel>
                <div className="flex items-center gap-3">
                  {logo ? (
                    <img
                      src={logo}
                      alt="Logo preview"
                      className="size-8 rounded-lg object-contain"
                    />
                  ) : (
                    <BrandMark />
                  )}
                  <Input
                    id="brand-logo"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    onChange={async (event) => {
                      const file = event.target.files?.[0]
                      if (!file) return
                      if (file.size > 200 * 1024) {
                        toast.error("Choose a logo under 200 KB.")
                        return
                      }
                      setLogo(await readImage(file))
                    }}
                  />
                  {logo && (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setLogo("")}
                    >
                      Remove
                    </Button>
                  )}
                </div>
                <FieldDescription>
                  Square PNG, JPEG, WebP or SVG under 200 KB. Also used as the
                  favicon.
                </FieldDescription>
              </Field>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={busy}>
                Save branding
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setLogo("")
                  setColor(defaults.color)
                  void save({ name: "", tagline: "", color: "", logo: "" })
                }}
              >
                Reset to default
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
