import { useSyncExternalStore } from "react"

export type Run = (
  path: string,
  method: string,
  body?: unknown
) => Promise<{ result: unknown } | null>

function subscribe(changed: () => void) {
  window.addEventListener("hashchange", changed)
  return () => window.removeEventListener("hashchange", changed)
}

export function go(view: string, id = "") {
  window.location.hash = id ? `/${view}/${encodeURIComponent(id)}` : `/${view}`
}

/** The current `#/view/id` location as a pair. */
export function useRoute(): [string, string] {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  const [, view = "home", id = ""] = hash.split("/")
  try {
    return [view, decodeURIComponent(id)]
  } catch {
    return ["home", ""]
  }
}

let requestedTab = ""
/** Opens a service on a given tab, e.g. "logs". */
export function openService(id: string, tab: string) {
  requestedTab = tab
  go("service", id)
}
export function takeRequestedTab(fallback: string) {
  const tab = requestedTab || fallback
  requestedTab = ""
  return tab
}
