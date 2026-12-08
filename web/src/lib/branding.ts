import { useSyncExternalStore } from "react"

export interface Branding {
  name: string
  tagline: string
  color: string
  logo: string
}

export const defaults: Branding = {
  name: "Dokplaypi",
  tagline: "Your services, on your Pi.",
  color: "#4884fd",
  logo: "",
}

let current = defaults
const listeners = new Set<() => void>()

/** Applies saved branding to the page title, brand color and favicon. */
export function applyBranding(saved: Partial<Branding>) {
  current = {
    name: saved.name || defaults.name,
    tagline: saved.tagline || defaults.tagline,
    color: saved.color || defaults.color,
    logo: saved.logo || "",
  }
  document.title = current.name
  document.documentElement.style.setProperty("--brand", current.color)
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", current.color)
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (icon) {
    icon.href = current.logo || "/favicon.svg"
    icon.type = current.logo ? "" : "image/svg+xml"
  }
  listeners.forEach((listener) => listener())
}

export async function loadBranding() {
  try {
    const response = await fetch("/api/branding")
    if (response.ok) applyBranding(await response.json())
  } catch {
    // The defaults stay in place.
  }
}

export function useBranding() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current
  )
}
