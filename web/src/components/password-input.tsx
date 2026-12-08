import { useState, type ComponentProps } from "react"
import { RiEyeLine, RiEyeOffLine } from "@remixicon/react"
import { Tip } from "@/components/tip"
import { Input } from "@/components/ui/input"

export function PasswordInput(props: ComponentProps<typeof Input>) {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <Input {...props} type={shown ? "text" : "password"} className="pr-9" />
      <Tip label={shown ? "Hide password" : "Show password"}>
        <button
          type="button"
          className="absolute inset-y-0 right-0 grid w-9 place-items-center text-muted-foreground hover:text-foreground"
          aria-label={shown ? "Hide password" : "Show password"}
          aria-pressed={shown}
          onClick={() => setShown(!shown)}
        >
          {shown ? (
            <RiEyeOffLine className="size-4" />
          ) : (
            <RiEyeLine className="size-4" />
          )}
        </button>
      </Tip>
    </div>
  )
}
