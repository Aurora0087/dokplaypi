import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { DirectionProvider } from "@base-ui/react/direction-provider"
import {
  RiAlertLine,
  RiCheckLine,
  RiCloseLine,
  RiInformationLine,
  RiLoader4Line,
} from "@remixicon/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { cn } from "cn"

/** Height of one line of toast text, used to size the collapsed pile. */
export const LINE_HEIGHT = 20

export type ToastSide = "top" | "bottom"
export type ToastAlign = "start" | "center" | "end"
export type ToastPosition = `${ToastSide}-${ToastAlign}`
export const toastPositions: ToastPosition[] = [
  "top-start",
  "top-center",
  "top-end",
  "bottom-start",
  "bottom-center",
  "bottom-end",
]

export type ToastState = "default" | "success" | "error" | "loading" | "info"

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastInput {
  id?: string
  title: ReactNode
  description?: ReactNode
  state?: ToastState
  action?: ToastAction
  /** Milliseconds before it closes. Zero keeps it open. */
  duration?: number
}

/** A toast as the store holds it. */
export interface Note extends Required<Pick<ToastInput, "id" | "state">> {
  title: ReactNode
  description?: ReactNode
  action?: ToastAction
  duration: number
  created: number
}

/** Counts down while a toast is visible and not hovered. */
export class ToastClock {
  remaining: number
  private started = 0
  private running = false

  constructor(duration: number) {
    this.remaining = duration
  }

  start(now = Date.now()) {
    if (this.running || this.remaining <= 0) return
    this.running = true
    this.started = now
  }

  pause(now = Date.now()) {
    if (!this.running) return
    this.remaining -= now - this.started
    this.running = false
  }

  left(now = Date.now()) {
    return this.running ? this.remaining - (now - this.started) : this.remaining
  }
}

/** Where a card sits in the stack. */
export interface StackSlot {
  y: number
  scale: number
  opacity: number
}

let notes: Note[] = []
const listeners = new Set<() => void>()
let serial = 0

function publish(next: Note[]) {
  notes = next
  listeners.forEach((listener) => listener())
}

/** Default lifetime by state. Errors stay longer; loading waits for an update. */
export function dismissDelay(state: ToastState) {
  return state === "loading" ? 0 : state === "error" ? 8000 : 4500
}

/** Adds a toast, or replaces the one with the same id. */
export function upsertToast(input: ToastInput) {
  const id = input.id ?? `toast-${++serial}`
  const state = input.state ?? "default"
  const note: Note = {
    id,
    state,
    title: input.title,
    description: input.description,
    action: input.action,
    duration: input.duration ?? dismissDelay(state),
    created: Date.now(),
  }
  const index = notes.findIndex((existing) => existing.id === id)
  publish(
    index < 0
      ? [note, ...notes].slice(0, 12)
      : notes.map((existing) => (existing.id === id ? note : existing))
  )
  return id
}

export function dismissToast(id?: string) {
  publish(id ? notes.filter((note) => note.id !== id) : [])
}

type Shortcut = (
  title: ReactNode,
  rest?: Omit<ToastInput, "title" | "state">
) => string

export const toast = Object.assign(
  (input: ToastInput | string) =>
    upsertToast(typeof input === "string" ? { title: input } : input),
  {
    success: ((title, rest) =>
      upsertToast({ ...rest, title, state: "success" })) as Shortcut,
    error: ((title, rest) =>
      upsertToast({ ...rest, title, state: "error" })) as Shortcut,
    info: ((title, rest) =>
      upsertToast({ ...rest, title, state: "info" })) as Shortcut,
    loading: ((title, rest) =>
      upsertToast({ ...rest, title, state: "loading" })) as Shortcut,
    async promise<T>(
      work: Promise<T>,
      text: {
        loading: ReactNode
        success: ReactNode
        error: (error: unknown) => ReactNode
      }
    ) {
      const id = upsertToast({ title: text.loading, state: "loading" })
      try {
        const result = await work
        upsertToast({ id, title: text.success, state: "success" })
        return result
      } catch (error) {
        upsertToast({ id, title: text.error(error), state: "error" })
        throw error
      }
    },
  }
)

/** Re-renders on an interval, so progress bars move. */
export function tick(interval = 100) {
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const [, setNow] = useState(0)
  // eslint-disable-next-line react-hooks/rules-of-hooks
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), interval)
    return () => window.clearInterval(timer)
  }, [interval])
}

/** Collapsed: cards tuck behind the front one. */
export function pileSlot(
  index: number,
  front: number,
  side: ToastSide
): StackSlot {
  const direction = side === "top" ? 1 : -1
  return {
    y:
      direction * index * 10 +
      (index ? direction * (front - LINE_HEIGHT * 3) * 0 : 0),
    scale: 1 - index * 0.05,
    opacity: index > 2 ? 0 : 1 - index * 0.15,
  }
}

/** Expanded: cards spread out using their measured heights. */
export function fanSlot(
  index: number,
  heights: number[],
  side: ToastSide,
  gap = 8
): StackSlot {
  const offset = heights
    .slice(0, index)
    .reduce((sum, height) => sum + height + gap, 0)
  return { y: (side === "top" ? 1 : -1) * offset, scale: 1, opacity: 1 }
}

const icons: Record<ToastState, ReactNode> = {
  default: null,
  info: <RiInformationLine className="size-4 text-[var(--brand)]" />,
  success: <RiCheckLine className="size-4 text-emerald-500" />,
  error: <RiAlertLine className="size-4 text-destructive" />,
  loading: (
    <RiLoader4Line className="size-4 animate-spin text-muted-foreground" />
  ),
}

/** The content of one toast. */
export function ToastMessage({
  note,
  progress,
  className,
}: {
  note: Note
  progress?: number
  className?: string
}) {
  return (
    <div
      className={cn(
        "relative grid w-full grid-cols-[auto_1fr_auto] items-start gap-x-3 overflow-hidden rounded-xl border bg-popover p-4 pr-3 text-popover-foreground shadow-lg",
        className
      )}
    >
      <span className="mt-0.5 empty:hidden">{icons[note.state]}</span>
      <div
        className={cn("grid min-w-0 gap-1", !icons[note.state] && "col-span-2")}
      >
        <p className="text-sm/5 font-medium break-words">{note.title}</p>
        {note.description && (
          <p className="text-xs/5 break-words text-muted-foreground">
            {note.description}
          </p>
        )}
        {note.action && (
          <button
            type="button"
            data-slot="toast-action"
            data-sound="click"
            className="mt-1 w-fit rounded-md border px-2 py-1 text-xs font-medium hover:bg-muted"
            onClick={() => {
              note.action!.onClick()
              dismissToast(note.id)
            }}
          >
            {note.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        data-slot="toast-close"
        data-sound="close"
        className="-mt-1 grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        onClick={() => dismissToast(note.id)}
      >
        <RiCloseLine className="size-4" />
      </button>
      {progress !== undefined && (
        <span
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-[var(--brand)]/70"
          style={{ transform: `scaleX(${Math.max(0, progress)})` }}
        />
      )}
    </div>
  )
}

/** One card in the stack. It owns its countdown. */
export function StackCard({
  note,
  slot,
  side,
  paused,
  measure,
  front,
}: {
  note: Note
  slot: StackSlot
  side: ToastSide
  paused: boolean
  measure: (id: string, height: number) => void
  front: boolean
}) {
  const reduce = useReducedMotion()
  const element = useRef<HTMLLIElement>(null)
  const [clock] = useState(() => new ToastClock(note.duration))
  tick(note.duration ? 100 : 60_000)

  useLayoutEffect(() => {
    const target = element.current!
    const observer = new ResizeObserver(() =>
      measure(note.id, target.offsetHeight)
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [note.id, measure])

  useEffect(() => {
    if (!note.duration) return
    if (paused) clock.pause()
    else clock.start()
    const timer = window.setTimeout(
      () => {
        if (!paused) dismissToast(note.id)
      },
      Math.max(0, clock.left())
    )
    return () => window.clearTimeout(timer)
  }, [paused, note.id, note.duration, clock])

  const enter = side === "top" ? -24 : 24
  return (
    <motion.li
      ref={element}
      layout={false}
      data-slot="toast"
      data-state={note.state}
      role={note.state === "error" ? "alert" : "status"}
      aria-atomic
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: enter, scale: 0.96 }}
      animate={reduce ? { opacity: slot.opacity } : { ...slot }}
      exit={
        reduce
          ? { opacity: 0 }
          : { opacity: 0, scale: 0.96, transition: { duration: 0.15 } }
      }
      transition={{ type: "spring", stiffness: 420, damping: 36 }}
      className={cn(
        "absolute inset-x-0 list-none",
        side === "top" ? "top-0 origin-top" : "bottom-0 origin-bottom",
        !front && "pointer-events-auto"
      )}
      style={{ zIndex: 100 }}
      onKeyDown={(event) => {
        if (event.key === "Escape") dismissToast(note.id)
      }}
    >
      <ToastMessage
        note={note}
        progress={note.duration ? clock.left() / note.duration : undefined}
      />
    </motion.li>
  )
}

/** Renders the toast stack. Mount once near the root. */
export function Toasts({
  position = "bottom-end",
}: {
  position?: ToastPosition
}) {
  const list = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => notes
  )
  const [expanded, setExpanded] = useState(false)
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [side, align] = position.split("-") as [ToastSide, ToastAlign]
  const measure = useCallback(
    (id: string, height: number) =>
      setHeights((current) =>
        current[id] === height ? current : { ...current, [id]: height }
      ),
    []
  )

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      // Alt+T moves focus into the newest notification.
      if (event.altKey && event.key.toLowerCase() === "t")
        document
          .querySelector<HTMLElement>('[data-slot="toast"] button')
          ?.focus()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const ordered = list.map((note) => heights[note.id] ?? 64)
  const frontHeight = ordered[0] ?? 0
  const height = expanded
    ? ordered.reduce((sum, value) => sum + value + 8, 0)
    : frontHeight + Math.min(list.length - 1, 2) * 10

  return (
    <DirectionProvider direction="ltr">
      <section
        aria-label="Notifications (Alt+T)"
        aria-live="polite"
        className={cn(
          "pointer-events-none fixed z-[100] w-[min(24rem,calc(100vw-2rem))]",
          side === "top" ? "top-4" : "bottom-4",
          align === "start" && "left-4",
          align === "end" && "right-4",
          align === "center" && "left-1/2 -translate-x-1/2"
        )}
      >
        <ol
          className="pointer-events-auto relative transition-[height] duration-200"
          style={{ height: list.length ? height : 0 }}
          onMouseEnter={() => setExpanded(true)}
          onMouseLeave={() => setExpanded(false)}
          onFocus={() => setExpanded(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              setExpanded(false)
          }}
        >
          <AnimatePresence initial={false}>
            {list.map((note, index) => (
              <StackCard
                key={note.id}
                note={note}
                side={side}
                front={index === 0}
                paused={expanded}
                measure={measure}
                slot={
                  expanded
                    ? fanSlot(index, ordered, side)
                    : pileSlot(index, frontHeight, side)
                }
              />
            ))}
          </AnimatePresence>
        </ol>
      </section>
    </DirectionProvider>
  )
}
