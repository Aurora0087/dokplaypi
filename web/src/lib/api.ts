export interface Template {
  id: string
  name: string
  description: string
  image: string
  memory: number
  port: number
}

export type BuildType =
  "image" | "dockerfile" | "static" | "nixpacks" | "railpack"

export const buildTypes: { value: BuildType; label: string }[] = [
  { value: "image", label: "Docker image" },
  { value: "dockerfile", label: "Dockerfile" },
  { value: "static", label: "Static site" },
  { value: "nixpacks", label: "Nixpacks" },
  { value: "railpack", label: "Railpack" },
]

export interface DockerContainer {
  ID: string
  Names: string
  Image: string
  State: string
  Status: string
  Ports: string
}

export interface ServiceConfig {
  id: string
  name: string
  project: string
  template: string | null
  image: string
  memory: number
  port: number
  containerPort: number
  lanWeb: boolean
  /** Joined to the project network; reachable by other services as its id. */
  internal: boolean
  /** Custom name like "files.local"; empty uses the generated one. */
  domain: string
  /** Replaces the image CMD; empty keeps the default. */
  command: string
  upstreamDns: string | null
  env: { key: string; value: string }[]
  volumes: { name: string; path: string }[]
  tags: string[]
  build: BuildType
  repository: string
  dockerfile: string
  pending: boolean
}

export type DeployStatus = "running" | "done" | "error"

export interface Service extends Omit<ServiceConfig, "env"> {
  state: string | null
  lanPort: number | null
  loopbackPort: number | null
  lastDeploy: DeployStatus | null
}

export interface Deployment {
  started: number
  finished: number | null
  status: DeployStatus
  log: string
}

export interface ContainerStats {
  CPUPerc: string
  MemUsage: string
  MemPerc: string
  NetIO: string
  BlockIO: string
  PIDs: string
}

export interface HostStats {
  hostname: string
  memoryTotal: number
  memoryUsed: number
  diskTotal: number
  diskUsed: number
  load: string
  cpuTotal: number
  cpuIdle: number
  netRx: number
  netTx: number
  diskRead: number
  diskWrite: number
  swapTotal: number
  swapUsed: number
  temperature: number | null
}

export interface Dashboard {
  host: HostStats
  lanHost: string | null
  /** e.g. ".pizero.local" when the port-80 name proxy runs. */
  domainSuffix: string | null
  /** Port 443 serves every app name with the Pi's local CA. */
  https: boolean
  recentDeployments: {
    service: string
    started: number
    finished: number | null
    status: DeployStatus
  }[]
  engineError: string
  memoryLimits: boolean
  templates: Template[]
  dailyCleanup: boolean
  lastCleanup: number
  time: number
  timezone: string
  version: string
  projects: string[]
  services: Service[]
}

export interface Session {
  authenticated: boolean
  needsSetup: boolean
  canSetup: boolean
  email: string | null
}

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown
): Promise<T> {
  const headers = new Headers()
  if (method !== "GET") headers.set("X-Dokplaypi", "1")
  if (body !== undefined) headers.set("Content-Type", "application/json")
  const response = await fetch("/api/" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(method === "GET" ? 30_000 : 180_000),
  })
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}))
    throw new ApiError(
      problem.error || `Request failed (${response.status})`,
      response.status
    )
  }
  return response.json()
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}
