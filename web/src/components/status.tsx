import type { Service } from "@/lib/api"

export function Status({ service }: { service: Service }) {
  const [label, color] =
    service.lastDeploy === "running"
      ? ["Deploying", "bg-chart-1 motion-safe:animate-pulse"]
      : service.state === "running"
        ? ["Running", "bg-emerald-500"]
        : service.lastDeploy === "error"
          ? ["Deploy failed", "bg-destructive"]
          : service.state
            ? ["Stopped", "bg-muted-foreground"]
            : ["Not deployed", "bg-border"]
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
      <span aria-hidden className={`size-2 rounded-full ${color}`} />
      {label}
    </span>
  )
}
