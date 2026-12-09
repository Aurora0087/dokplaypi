import { BrandMark } from "@/components/brand-mark"
import { useBranding } from "@/lib/branding"
import {
  RiFolder3Line,
  RiHome5Line,
  RiLineChartLine,
  RiLogoutBoxRLine,
  RiServerLine,
  RiShieldCheckLine,
  RiShip2Line,
  RiSmartphoneLine,
  RiTimerLine,
  RiUserLine,
} from "@remixicon/react"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"

export const pages = [
  "home",
  "projects",
  "monitoring",
  "docker",
  "schedules",
  "profile",
  "sessions",
  "certificates",
  "settings",
] as const
export type Page = (typeof pages)[number]

const groups = [
  {
    label: "Home",
    items: [
      { page: "home", title: "Home", Icon: RiHome5Line },
      { page: "projects", title: "Projects", Icon: RiFolder3Line },
      { page: "monitoring", title: "Monitoring", Icon: RiLineChartLine },
      { page: "docker", title: "Docker", Icon: RiShip2Line },
      { page: "schedules", title: "Scheduled tasks", Icon: RiTimerLine },
    ],
  },
  {
    label: "Settings",
    items: [
      { page: "profile", title: "Profile", Icon: RiUserLine },
      { page: "sessions", title: "Sessions", Icon: RiSmartphoneLine },
      { page: "settings", title: "Server", Icon: RiServerLine },
      {
        page: "certificates",
        title: "Certificates",
        Icon: RiShieldCheckLine,
      },
    ],
  },
] as const

export function AppSidebar({
  email,
  page,
  navigate,
  signOut,
}: {
  email: string
  page: Page
  navigate: (page: Page) => void
  signOut: () => void
}) {
  const sidebar = useSidebar()
  const brand = useBranding()
  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              className="group-data-[collapsible=icon]:justify-center"
              tooltip={brand.name}
              onClick={() => navigate("projects")}
            >
              <BrandMark />
              <span className="grid flex-1 gap-0.5 truncate group-data-[collapsible=icon]:hidden">
                <strong className="truncate">{brand.name}</strong>
                <small className="text-muted-foreground">Local server</small>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {groups.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarMenu>
              {group.items.map(({ page: item, title, Icon }) => (
                <SidebarMenuItem key={item}>
                  <SidebarMenuButton
                    isActive={page === item}
                    tooltip={title}
                    onClick={() => {
                      navigate(item)
                      sidebar.setOpenMobile(false)
                    }}
                  >
                    <Icon />
                    <span>{title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              size="lg"
              tooltip="Sign out"
              onClick={signOut}
              className="group-data-[collapsible=icon]:justify-center"
            >
              <RiLogoutBoxRLine />
              <span className="grid flex-1 gap-0.5 truncate group-data-[collapsible=icon]:hidden">
                <strong>Sign out</strong>
                <small className="truncate text-muted-foreground">
                  {email}
                </small>
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
