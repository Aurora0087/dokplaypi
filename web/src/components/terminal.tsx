import { useEffect, useRef, useState } from "react"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal as XTerm } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { Button } from "@/components/ui/button"

export default function Terminal({ container }: { container: string }) {
  const element = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [closed, setClosed] = useState(false)

  useEffect(() => {
    const term = new XTerm({ cursorBlink: true, fontSize: 13 })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(element.current!)
    fit.fit()
    const protocol = location.protocol === "https:" ? "wss" : "ws"
    const socket = new WebSocket(
      `${protocol}://${location.host}/api/terminal/${encodeURIComponent(container)}?cols=${term.cols}&rows=${term.rows}`
    )
    socket.binaryType = "arraybuffer"
    socket.onopen = () => term.focus()
    socket.onmessage = (event) => term.write(new Uint8Array(event.data))
    socket.onclose = () => setClosed(true)
    const send = (data: string | Uint8Array<ArrayBuffer>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data)
    }
    term.onData((data) => send(new TextEncoder().encode(data)))
    term.onResize((size) => send(JSON.stringify(size)))
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(element.current!)
    return () => {
      observer.disconnect()
      socket.onclose = null
      socket.close()
      term.dispose()
    }
  }, [container, attempt])

  return (
    <div className="grid min-w-0 gap-2">
      <div
        ref={element}
        className="h-80 min-w-0 overflow-hidden rounded-md bg-black p-2"
      />
      {closed && (
        <Button
          variant="outline"
          className="w-fit"
          onClick={() => {
            setClosed(false)
            setAttempt(attempt + 1)
          }}
        >
          Session ended. Reconnect
        </Button>
      )}
    </div>
  )
}
