import { confirm } from "@/components/confirm"
import { useCallback, useEffect, useState } from "react"
import { RiSmartphoneLine } from "@remixicon/react"
import { LoadingLines } from "@/components/loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { api, errorMessage } from "@/lib/api"

interface SessionRow {
  id: string
  ip: string
  device: string
  created: number
  expires: number
  current: boolean
}

const time = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })

export function Sessions({
  email,
  signedOut,
}: {
  email: string
  signedOut: () => Promise<void>
}) {
  const [rows, setRows] = useState<SessionRow[]>()
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")

  const load = useCallback(async () => {
    try {
      setRows(await api<SessionRow[]>("sessions"))
      setError("")
    } catch (error) {
      setError(errorMessage(error))
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load])

  async function revoke(row: SessionRow) {
    if (
      !(await confirm({
        title: row.current
          ? "Sign out of this browser?"
          : `Revoke ${row.device}?`,
        description: row.current
          ? undefined
          : `The browser at ${row.ip} is signed out immediately.`,
        action: row.current ? "Sign out" : "Revoke session",
        destructive: true,
      }))
    )
      return
    try {
      await api(`sessions/${row.id}`, "DELETE")
      if (row.current) await signedOut()
      else await load()
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  const needle = query.trim().toLowerCase()
  const shown = rows?.filter((row) =>
    `${row.ip} ${row.device}`.toLowerCase().includes(needle)
  )

  return (
    <Card className="rounded-xl">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <RiSmartphoneLine className="size-4" /> Sessions
        </CardTitle>
        <CardDescription>
          Browsers signed in to this Pi. Revoke a session to sign it out.
          Sessions last eight hours and end when Dokplaypi restarts.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <Input
          aria-label="Search sessions"
          placeholder="Search by IP or device"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="max-w-sm"
        />
        {error && <p className="text-destructive">{error}</p>}
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>IP address</TableHead>
                <TableHead>Device</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Active since</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown?.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      {email}
                      {row.current && (
                        <Badge variant="secondary">Current</Badge>
                      )}
                    </span>
                  </TableCell>
                  <TableCell className="font-mono">{row.ip}</TableCell>
                  <TableCell>{row.device}</TableCell>
                  <TableCell>
                    <Badge
                      variant="outline"
                      className="border-emerald-500/40 text-emerald-500"
                    >
                      Active
                    </Badge>
                  </TableCell>
                  <TableCell>{time(row.created)}</TableCell>
                  <TableCell>{time(row.expires)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void revoke(row)}
                    >
                      {row.current ? "Sign out" : "Revoke"}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {!rows && !error && <LoadingLines lines={3} />}
        {shown?.length === 0 && (
          <p className="text-muted-foreground">No matching sessions.</p>
        )}
      </CardContent>
    </Card>
  )
}
