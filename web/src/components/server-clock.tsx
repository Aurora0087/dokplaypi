import { useEffect, useState } from "react"
import type { Dashboard } from "@/lib/api"

export function ServerClock({ data }: { data: Dashboard }) {
  // Advance the last server reading locally between dashboard refreshes.
  const [offset] = useState(() => data.time * 1000 - Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const zone = data.timezone || "UTC"
  let clock: string
  try {
    clock = new Date(now + offset).toLocaleTimeString([], {
      timeZone: zone,
      hour12: false,
    })
  } catch {
    clock = new Date(now + offset).toLocaleTimeString([], { hour12: false })
  }
  return (
    <span className="hidden rounded-full border px-3 py-1 font-mono text-xs whitespace-nowrap text-muted-foreground sm:inline">
      Server time <strong className="text-foreground">{clock}</strong> · {zone}
    </span>
  )
}
