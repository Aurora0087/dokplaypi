import { useCallback, useEffect, useState, type ReactNode } from "react"
import { RiRefreshLine } from "@remixicon/react"
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"
import { LoadingLines } from "@/components/loading"
import { Tip } from "@/components/tip"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { api, errorMessage, type HostStats } from "@/lib/api"

export interface Sample extends HostStats {
  time: number
}

const colors = {
  blue: "var(--brand)",
  pink: "oklch(0.64 0.2 5)",
  orange: "oklch(0.75 0.16 65)",
  purple: "oklch(0.63 0.2 300)",
}

const units = ["B", "KB", "MB", "GB", "TB"]

function bytes(value: number) {
  let size = value
  let unit = 0
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000
    unit++
  }
  return `${size.toFixed(unit ? 2 : 0)} ${units[unit]}`
}

/** Reads Docker's human sizes such as "1.092GB" or "65.67kB". */
function parseSize(text: string) {
  const match = /^([\d.]+)\s*([kKMGT]?)B/.exec(text.trim())
  if (!match) return 0
  const power = { "": 0, k: 1, K: 1, M: 2, G: 3, T: 4 }[match[2]] ?? 0
  return Number(match[1]) * 1000 ** power
}

const tooltipStyle = {
  background: "var(--popover)",
  color: "var(--popover-foreground)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  fontSize: 12,
}
const axis = { fill: "var(--muted-foreground)", fontSize: 10 }

function Meter({ value }: { value: number }) {
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className="h-2.5 overflow-hidden rounded-full bg-muted"
    >
      <div
        className="h-full rounded-full bg-foreground transition-[width] duration-500"
        style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
      />
    </div>
  )
}

function Panel({
  title,
  summary,
  action,
  children,
}: {
  title: string
  summary: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Card className="rounded-xl">
      <CardHeader className="flex items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <CardTitle>{title}</CardTitle>
          <p className="text-muted-foreground">{summary}</p>
        </div>
        {action}
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  )
}

interface Series {
  key: string
  label: string
  color: string
}

function Chart({
  data,
  series,
  unit,
  max,
}: {
  data: Record<string, number | string | null>[]
  series: Series[]
  unit: string
  max?: number
}) {
  return (
    <div className="h-48 min-w-0">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={{ top: 6, right: 8, bottom: 0, left: 0 }}
        >
          <defs>
            {series.map(({ key, color }) => (
              <linearGradient
                key={key}
                id={`fill-${key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={color} stopOpacity={0.45} />
                <stop offset="100%" stopColor={color} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="time"
            tick={axis}
            minTickGap={32}
            tickLine={false}
            axisLine={false}
          />
          <YAxis
            width={40}
            tick={axis}
            tickLine={false}
            axisLine={false}
            domain={[0, max ?? "auto"]}
            tickFormatter={(value: number) =>
              `${value >= 10 ? Math.round(value) : Number(value.toFixed(1))}${unit === "%" ? "%" : ""}`
            }
          />
          <Tooltip
            contentStyle={tooltipStyle}
            formatter={(value, name) => [
              `${Number(Number(value).toFixed(2))} ${unit}`,
              name,
            ]}
          />
          {series.length > 1 && (
            <Legend
              iconType="square"
              iconSize={8}
              wrapperStyle={{ fontSize: 12 }}
            />
          )}
          {series.map(({ key, label, color }) => (
            <Area
              key={key}
              name={label}
              dataKey={key}
              stroke={color}
              strokeWidth={1.5}
              fill={`url(#fill-${key})`}
              isAnimationActive={false}
              dot={false}
              connectNulls
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

interface UsageRow {
  Type: string
  Size: string
}

function DockerUsage() {
  const [rows, setRows] = useState<UsageRow[]>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await api<UsageRow[]>("docker-usage"))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const names: Record<string, [string, string]> = {
    "Build Cache": ["Build cache", colors.purple],
    Containers: ["Containers", colors.pink],
    Images: ["Images", colors.blue],
    "Local Volumes": ["Volumes", colors.orange],
  }
  const slices = (rows ?? []).map((row) => ({
    name: names[row.Type]?.[0] ?? row.Type,
    color: names[row.Type]?.[1] ?? colors.blue,
    value: parseSize(row.Size),
  }))
  const total = slices.reduce((sum, slice) => sum + slice.value, 0)

  return (
    <Panel
      title="Docker disk usage"
      summary={rows ? `Total: ${bytes(total)}` : "Measuring…"}
      action={
        <Tip label="Measure again">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Refresh Docker disk usage"
            disabled={loading}
            onClick={() => void load()}
          >
            <RiRefreshLine className={loading ? "animate-spin" : ""} />
          </Button>
        </Tip>
      }
    >
      {error && <p className="text-destructive">{error}</p>}
      {!rows && !error && (
        <div aria-hidden className="animate-pulse">
          <div className="grid h-56 place-items-center">
            <div className="relative grid aspect-square h-[78%] place-items-center rounded-full bg-muted">
              <div className="absolute inset-[13%] rounded-full bg-card" />
              <div className="relative grid place-items-center gap-1.5">
                <div className="h-5 w-16 rounded bg-muted" />
                <div className="h-3 w-20 rounded bg-muted" />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-1">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-1.5">
                <div className="size-2 rounded-sm bg-muted" />
                <div className="h-3 w-16 rounded bg-muted" />
              </div>
            ))}
          </div>
        </div>
      )}
      {rows && (
        <>
          <div className="relative h-56">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices.filter((slice) => slice.value > 0)}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="58%"
                  outerRadius="78%"
                  paddingAngle={1}
                  stroke="none"
                  isAnimationActive={false}
                >
                  {slices
                    .filter((slice) => slice.value > 0)
                    .map((slice) => (
                      <Cell key={slice.name} fill={slice.color} />
                    ))}
                </Pie>
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(value) => bytes(Number(value))}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-x-0 top-1/2 grid -translate-y-1/2 place-items-center">
              <strong className="text-xl">{bytes(total)}</strong>
              <span className="text-xs text-muted-foreground">
                Docker usage
              </span>
            </div>
          </div>
          <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs">
            {slices.map((slice) => (
              <li key={slice.name} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 rounded-sm"
                  style={{ background: slice.color }}
                />
                {slice.name}
                <span className="text-muted-foreground">
                  {bytes(slice.value)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Panel>
  )
}

/** The Pi starts slowing itself down (soft throttling) at 80 °C. */
function heat(celsius: number) {
  if (celsius >= 80) return "throttling"
  if (celsius >= 70) return "hot"
  if (celsius >= 60) return "warm"
  return "normal"
}

export default function Monitoring({ samples }: { samples: Sample[] }) {
  const latest = samples.at(-1)
  const data = samples.map((sample, index) => {
    const previous = samples[index - 1]
    const seconds = previous ? (sample.time - previous.time) / 1000 : 0
    const rate = (now: number, before?: number) =>
      previous && seconds > 0 && before !== undefined
        ? Math.max(0, (now - before) / seconds / 1e6)
        : null
    const ticks = previous ? sample.cpuTotal - previous.cpuTotal : 0
    return {
      time: new Date(sample.time).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      cpu:
        ticks > 0
          ? Math.min(
              100,
              Math.max(
                0,
                100 * (1 - (sample.cpuIdle - previous.cpuIdle) / ticks)
              )
            )
          : null,
      memory: sample.memoryUsed / 1024,
      swap: sample.swapUsed / 1024,
      temperature: sample.temperature,
      disk: sample.diskUsed / 1024 ** 2,
      read: rate(sample.diskRead, previous?.diskRead),
      write: rate(sample.diskWrite, previous?.diskWrite),
      rx: rate(sample.netRx, previous?.netRx),
      tx: rate(sample.netTx, previous?.netTx),
    }
  })
  const cpu = data.findLast((point) => point.cpu !== null)?.cpu ?? 0
  const mib = (kib: number) => `${(kib / 1024).toFixed(0)} MiB`
  const gb = (kib: number) => `${((kib * 1024) / 1e9).toFixed(2)} GB`

  if (!latest) return <LoadingLines />

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel
        title="CPU usage"
        summary={`Used: ${cpu.toFixed(1)}% · Load ${latest.load}`}
      >
        <Meter value={cpu} />
        <Chart
          data={data}
          unit="%"
          max={100}
          series={[{ key: "cpu", label: "CPU", color: colors.blue }]}
        />
      </Panel>
      <Panel
        title="Memory usage"
        summary={`Used: ${mib(latest.memoryUsed)} / Limit: ${mib(latest.memoryTotal)}`}
      >
        <Meter value={(100 * latest.memoryUsed) / latest.memoryTotal} />
        <Chart
          data={data}
          unit=" MiB"
          max={latest.memoryTotal / 1024}
          series={[{ key: "memory", label: "Memory", color: colors.pink }]}
        />
      </Panel>
      <Panel
        title="Temperature"
        summary={
          latest.temperature === null
            ? "No sensor"
            : `Now: ${latest.temperature.toFixed(1)} °C · ${heat(latest.temperature)}`
        }
      >
        <Meter value={((latest.temperature ?? 0) / 85) * 100} />
        <Chart
          data={data}
          unit=" °C"
          max={85}
          series={[{ key: "temperature", label: "SoC", color: colors.orange }]}
        />
      </Panel>
      <Panel
        title="Swap"
        summary={
          latest.swapTotal
            ? `Used: ${mib(latest.swapUsed)} / Limit: ${mib(latest.swapTotal)}`
            : "Swap is off"
        }
      >
        <Meter
          value={
            latest.swapTotal ? (100 * latest.swapUsed) / latest.swapTotal : 0
          }
        />
        <Chart
          data={data}
          unit=" MiB"
          max={Math.max(1, latest.swapTotal / 1024)}
          series={[{ key: "swap", label: "Swap", color: colors.purple }]}
        />
      </Panel>
      <Panel
        title="Disk space"
        summary={`Used: ${gb(latest.diskUsed)} / Limit: ${gb(latest.diskTotal)}`}
      >
        <Meter value={(100 * latest.diskUsed) / latest.diskTotal} />
        <Chart
          data={data}
          unit=" GiB"
          max={latest.diskTotal / 1024 ** 2}
          series={[{ key: "disk", label: "Disk", color: colors.orange }]}
        />
      </Panel>
      <DockerUsage />
      <Panel
        title="Block I/O"
        summary={`Read: ${bytes(latest.diskRead)} / Write: ${bytes(latest.diskWrite)} since boot`}
      >
        <Chart
          data={data}
          unit=" MB/s"
          series={[
            { key: "read", label: "Read", color: colors.blue },
            { key: "write", label: "Write", color: colors.pink },
          ]}
        />
      </Panel>
      <Panel
        title="Network I/O"
        summary={`In: ${bytes(latest.netRx)} / Out: ${bytes(latest.netTx)} since boot`}
      >
        <Chart
          data={data}
          unit=" MB/s"
          series={[
            { key: "rx", label: "In", color: colors.blue },
            { key: "tx", label: "Out", color: colors.pink },
          ]}
        />
      </Panel>
    </div>
  )
}
