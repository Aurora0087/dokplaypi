import { RiBox3Line } from "@remixicon/react"
import actual from "@/assets/icons/actual-budget.svg"
import adguard from "@/assets/icons/adguard-home.svg"
import kitchenowl from "@/assets/icons/kitchenowl.svg"
import qdrant from "@/assets/icons/qdrant.svg"
import filebrowser from "@/assets/icons/filebrowser.svg"
import mariadb from "@/assets/icons/mariadb.svg"
import nginx from "@/assets/icons/nginx.svg"
import pihole from "@/assets/icons/pi-hole.svg"
import postgresql from "@/assets/icons/postgresql.svg"
import redis from "@/assets/icons/redis.svg"
import traefik from "@/assets/icons/traefik.svg"

// Keyed by image repository name, so custom applications get icons too.
const icons: Record<string, string> = {
  "actual-server": actual,
  adguardhome: adguard,
  kitchenowl,
  qdrant,
  filebrowser,
  mariadb,
  nginx,
  pihole,
  postgres: postgresql,
  redis,
  traefik,
  whoami: traefik,
}

export function AppIcon({
  image,
  className = "size-5",
}: {
  image: string
  className?: string
}) {
  const name = image.split("@")[0].split("/").at(-1)!.split(":")[0]
  return Object.hasOwn(icons, name) ? (
    <img
      src={icons[name]}
      alt=""
      className={`shrink-0 object-contain ${className}`}
    />
  ) : (
    <RiBox3Line aria-hidden className={`shrink-0 ${className}`} />
  )
}
