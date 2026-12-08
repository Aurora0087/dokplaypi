import { useSyncExternalStore } from "react"

/** The last button pressed; it shows a spinner while an action runs. */
let pressed: EventTarget | null = null
let busy = false
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((listener) => listener())

export function markPressed(target: EventTarget | null) {
  pressed = target
}

export function setBusySignal(next: boolean) {
  busy = next
  if (!next) pressed = null
  emit()
}

export function useBusyFor(target: EventTarget | null) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => busy && target !== null && pressed === target
  )
}
