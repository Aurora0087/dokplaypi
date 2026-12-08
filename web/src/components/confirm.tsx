import { useState, useSyncExternalStore } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"

interface Request {
  title: string
  description?: string
  action?: string
  destructive?: boolean
  resolve: (ok: boolean) => void
}

let pending: Request | undefined
const listeners = new Set<() => void>()

/** Asks the user to confirm. Resolves true only if they accept. */
export function confirm(options: Omit<Request, "resolve">) {
  pending?.resolve(false)
  return new Promise<boolean>((resolve) => {
    pending = { ...options, resolve }
    listeners.forEach((listener) => listener())
  })
}

function close(ok: boolean) {
  pending?.resolve(ok)
  pending = undefined
  listeners.forEach((listener) => listener())
}

export function ConfirmHost() {
  const request = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => pending
  )
  // Keep the text while the dialog animates closed.
  const [shown, setShown] = useState(request)
  if (request && request !== shown) setShown(request)
  return (
    <AlertDialog
      open={Boolean(request)}
      onOpenChange={(open) => !open && close(false)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{shown?.title}</AlertDialogTitle>
          {shown?.description && (
            <AlertDialogDescription>{shown.description}</AlertDialogDescription>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant={shown?.destructive ? "destructive" : "default"}
            onClick={() => close(true)}
          >
            {shown?.action ?? "Continue"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
