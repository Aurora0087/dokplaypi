import * as React from "react"
import { RiLoader4Line } from "@remixicon/react"
import { markPressed, useBusyFor } from "@/lib/busy"
import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

// Tactile buttons: a top highlight, a soft gradient, and a press that sinks.
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-md border text-xs font-medium whitespace-nowrap transition-[background-color,box-shadow,transform,color] duration-150 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-background active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive data-loading:disabled:opacity-100 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "btn-brand",
        push: "btn-push",
        outline:
          "border-border bg-linear-to-b from-background to-muted text-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.06),0_1px_2px_rgb(0_0_0/0.12)] hover:to-accent aria-expanded:bg-muted dark:border-input",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.06)] hover:bg-accent",
        ghost:
          "border-transparent hover:bg-muted hover:text-foreground aria-expanded:bg-muted dark:hover:bg-muted/60",
        destructive:
          "border-destructive/40 bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:ring-destructive/40",
        link: "border-transparent text-primary underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5",
        xs: "h-6 gap-1 rounded px-2 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-4 text-sm has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        icon: "size-8",
        "icon-xs": "size-6 rounded [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  loading,
  onClick,
  children,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & { loading?: boolean }) {
  const [element, setElement] = React.useState<HTMLElement | null>(null)
  const [local, setLocal] = React.useState(false)
  const shared = useBusyFor(element)
  const pending = Boolean(loading) || local || shared
  return (
    <ButtonPrimitive
      ref={setElement}
      data-slot="button"
      data-loading={pending || undefined}
      aria-busy={pending || undefined}
      className={cn(buttonVariants({ variant, size, className }))}
      onClick={(event) => {
        markPressed(event.currentTarget)
        const result: unknown = onClick?.(event)
        if (result instanceof Promise) {
          setLocal(true)
          void result.finally(() => setLocal(false))
        }
      }}
      {...props}
    >
      {pending ? (
        <>
          <span className="invisible inline-flex items-center gap-1.5">
            {children as React.ReactNode}
          </span>
          <span className="absolute inset-0 flex items-center justify-center">
            <RiLoader4Line className="animate-spin" />
          </span>
        </>
      ) : (
        children
      )}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants }
