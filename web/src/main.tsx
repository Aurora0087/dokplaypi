import { StrictMode } from "react"
import { ConfirmHost } from "@/components/confirm"
import { Toasts } from "@/components/ui/toast"
import { createRoot } from "react-dom/client"

import "./index.css"
import { TooltipProvider } from "@/components/ui/tooltip"
import App from "./App.tsx"
import { loadBranding } from "@/lib/branding"
import { ThemeProvider } from "@/components/theme-provider.tsx"

void loadBranding()

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider>
        <App />
        <Toasts />
        <ConfirmHost />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>
)
