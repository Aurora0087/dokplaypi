import { RiCpuLine } from "@remixicon/react"
import { useBranding } from "@/lib/branding"

export function BrandMark() {
  const { logo } = useBranding()
  return logo ? (
    <img
      src={logo}
      alt=""
      className="size-8 shrink-0 rounded-lg object-contain"
    />
  ) : (
    <span className="brand-mark shrink-0">
      <RiCpuLine className="size-5" />
    </span>
  )
}
