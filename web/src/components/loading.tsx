import { Skeleton } from "@/components/ui/skeleton"

/** Placeholder cards shaped like the content that is loading. */
export function LoadingCards({ count = 3 }: { count?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
    >
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="grid gap-3 rounded-xl border p-4">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-3 w-1/2" />
          <Skeleton className="mt-4 h-3 w-1/3" />
        </div>
      ))}
    </div>
  )
}

export function LoadingPage() {
  return (
    <div role="status" aria-label="Loading" className="grid gap-5">
      <div className="grid gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <LoadingCards />
    </div>
  )
}

export function LoadingLines({ lines = 8 }: { lines?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="grid gap-2 rounded-md bg-muted p-3"
    >
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton
          key={index}
          className="h-3 bg-foreground/10"
          style={{ width: `${55 + ((index * 37) % 40)}%` }}
        />
      ))}
    </div>
  )
}

export function LoadingPanel() {
  return (
    <div
      role="status"
      aria-label="Loading"
      className="grid gap-3 sm:grid-cols-2"
    >
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="grid gap-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-8 w-full" />
        </div>
      ))}
    </div>
  )
}
