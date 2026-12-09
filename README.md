# Dokplaypi

A single-node deployment dashboard for the Raspberry Pi Zero 2 W. A Rust REST service serves the compiled Vite and shadcn/ui dashboard. The Pi only needs the binary, its static files, and Docker. Docker holds the deployment state.

| Catalog app | Purpose | RAM cap | Pi loopback port |
| --- | --- | --- | --- |
| NGINX | Serves static files or the bundled welcome page | 32 MiB | 8081 |
| Whoami | Shows HTTP request headers and network information | 24 MiB | 8082 |
| Pi-hole | DNS filtering for LAN clients | 128 MiB | 8083 for admin, LAN 53 TCP/UDP for DNS |
| File Browser | Browser-based file uploads and downloads | 48 MiB | 8084 |
| ReadyMedia | DLNA streaming for compatible TVs and players | 48 MiB | LAN 8200 TCP and 1900 UDP |

The dashboard follows Dokploy's model at a scale that fits 512 MB of RAM. **Projects** group services. A service is either an **Application** (any prebuilt `linux/arm64` image) or one of the templates above. Each service page has settings, environment variables, named volumes (applications only), deployment history, logs, and container metrics. **Redeploy** pulls the image and replaces the container, restoring the previous one if the new one cannot start. Applications also support a **Dockerfile** build (pasted, or from a public Git repository) and a **Static site** build; builds run on the Pi, so keep them small. Services can be tagged and filtered. Each running container offers a terminal, the **Docker** page manages every container, and **Profile** changes your email and password. Nixpacks, private repositories, a reverse proxy with domains, and multiple users are not included.

## Install on a Raspberry Pi (one line)

Flash **Raspberry Pi OS Lite (64-bit)** with Wi-Fi and SSH enabled, SSH in, and run:

```sh
curl -fsSL https://raw.githubusercontent.com/Aurora0087/dokplaypi/main/install.sh | sudo bash
```

Or from a clone: `git clone https://github.com/Aurora0087/dokplaypi && sudo dokplaypi/install.sh`

The installer installs Docker and Avahi, downloads the latest release, creates a `dokplaypi` systemd service that starts on boot, and asks for the administrator email and password. Then open **http://&lt;hostname&gt;.local**. Run it again to update; `sudo bash install.sh --uninstall` removes it (`--uninstall --purge` also deletes data and Dokplaypi containers). Forgot the password? `~/dokplaypi/dokplaypi reset-password --data ~/dokplaypi/data`.

## Build on your workstation

Use Rust via rustup, a Node release supported by Vite 8, npm, and make. The Pi build is a static ARM64 Linux binary.

```sh
rustup target add aarch64-unknown-linux-musl
make pi
ssh aurora@pizero.local mkdir -p dokplaypi
scp -r build/pi/dokplaypi build/pi/web aurora@pizero.local:~/dokplaypi/
```

The Pi build targets 64-bit Linux. For local Linux development, use `make build` and run `./build/local/dokplaypi`. For hot reload, run `npm --prefix web run dev` in another terminal. Vite proxies REST calls to port 8787.

## Open the dashboard on your local network

Run this on the Pi. Use the Pi’s Wi-Fi address from `hostname -I` if it has changed. Create `~/media` first or omit `--media` if you do not plan to deploy ReadyMedia.

```sh
cd ~/dokplaypi
./dokplaypi --lan 192.168.1.42:8787 --media "$HOME/media"
```

First create the administrator account through the loopback listener. On your workstation, run:

```sh
ssh -N -L 8787:127.0.0.1:8787 aurora@pizero.local
```

Open **http://127.0.0.1:8787** and enter your email and a password of at least 12 characters. On a trusted home network, open **http://pizero.local:8787** or **http://192.168.1.42:8787** and sign in with that account. Both listeners support deployment and configuration after sign-in. The direct LAN listener uses HTTP, so use the SSH tunnel on shared or untrusted networks. Omit `--lan` for loopback-only operation.

The app keeps the password hash and saved app configuration in a private `data/` directory beside the binary. Use `--data DIR` to choose a different private directory. Sessions expire after eight hours or a restart.

The Pi process logs to `~/dokplaypi/dokplaypi.log`. If the Pi reboots, run the startup command above again.

## Configure and deploy from the dashboard

Open **Projects**, pick a project, then add an **Application** or a service **From template**. Save settings and press **Deploy**. Saved changes take effect on the next redeploy. Deleting a service removes its container and keeps its volumes. **Monitoring** charts the host, and **Server** shows capacity and removes unused images.

## Use the catalog apps

- **Pi-hole.** Deploy with Dokplaypi's LAN listener enabled and port 53 free on that address. Forward port 8083 over SSH and open `http://127.0.0.1:8083/admin/`. The first start downloads and indexes the blocklist before the admin page becomes available. The logs contain the generated password. Try the Pi's LAN IP as DNS on one device before changing anything on your router. DHCP stays with your router.
- **File Browser.** In the deployment dialog, enter a username and password to initialize the account on a fresh installation. With an existing database, supply the current username (usually `admin`) to update that account while keeping users, files, and settings. To reset a running instance, stop and remove the container, then deploy with credentials. Deploying without credentials preserves the saved account. The bootstrap password is printed only if the app creates a fresh database with no supplied credentials.
- **Pi-hole credentials.** The deployment dialog accepts a web password, supplied to the container as `FTLCONF_webserver_api_password`. Docker administrators can inspect that environment variable. Enter it again when recreating the container if you want the same override. Use the SSH dashboard tunnel to submit app credentials when the network is shared.
- **ReadyMedia.** Create `~/media`, put readable files there, and start Dokplaypi with `--media "$HOME/media"` plus the usual `--lan` option. After deployment, find **Dokplaypi Media** in a DLNA player on the same Wi-Fi. It serves the media folder read-only through `wlan0` and plays files using the client’s native format support.

Add `-L 8083:127.0.0.1:8083 -L 8084:127.0.0.1:8084` to the SSH command below to open the two web interfaces. Pi-hole and File Browser keep data in named volumes. Start with one service at a time and check available RAM before running several on the Zero 2 W.

## Enable deployments on the Pi

The account running Dokplaypi needs access to the local Docker socket. Check from that account:

```sh
docker info --format '{{.MemoryLimit}} {{.SwapLimit}}'
```

Deployments require both values to be `true`. On this Pi, `/proc/cmdline` showed `cgroup_disable=memory`. Raspberry Pi firmware can inject that flag at boot. To enable the controller on this Pi, add `cgroup_enable=memory cgroup_memory=1` to the existing single line in `/boot/firmware/cmdline.txt` and reboot. Recheck both Docker flags after reboot. Docker socket access gives the service account administrative control of the machine.

For a static site, create a directory with your `index.html` and start Dokplaypi with `--site /absolute/path/to/site`. Deploy NGINX from the catalog to mount that directory read-only. Update files in the directory to publish changes. If NGINX was already deployed without the mount, stop and remove the deployment before deploying it again.

Open an SSH tunnel from your workstation and visit **http://127.0.0.1:8787**. The additional forwards let you open catalog deployments from the dashboard.

```sh
ssh -N -L 8787:127.0.0.1:8787 -L 8081:127.0.0.1:8081 -L 8082:127.0.0.1:8082 aurora@pizero.local
```

New deployments publish their web ports on the Pi LAN address when configured and also listen on the Pi loopback address. Use Open on LAN from Services, or uncheck LAN publishing before deploying to require an SSH forward. Existing deployments keep their port bindings until recreated.

## REST API

| Method | Path | Purpose |
| --- | --- | --- |
| GET / POST | `/api/session` | Check session or sign in. First account setup is loopback-only |
| POST | `/api/logout` | End the active session |
| GET | `/api/dashboard` | Host metrics, templates, projects, and services |
| POST / DELETE | `/api/projects`, `/api/projects/{name}` | Create or delete a project |
| POST | `/api/services` | Create an application or template service |
| GET / PUT / DELETE | `/api/services/{id}` | Read, save, or delete a service |
| POST | `/api/services/{id}/{action}` | `deploy`, `start`, `stop`, or `restart` |
| GET | `/api/services/{id}/{resource}` | `deployments`, `logs`, or `stats` |
| POST | `/api/cleanup` | Remove unused Docker images |
| GET / POST | `/api/containers`, `/api/containers/{id}/{action}` | List, inspect, and control all containers |
| GET (WebSocket) | `/api/terminal/{id}` | Shell inside a container |
| PUT | `/api/profile` | Change email or password |

Sign in to get a session cookie, then send it with protected requests. Send `X-Dokplaypi: 1` with every non-GET request.

Template and app icons come from [Dashboard Icons](https://github.com/homarr-labs/dashboard-icons) (Apache-2.0).


## Nixpacks and Railpack builds

Choose Nixpacks or Railpack for a public HTTPS Git repository. Use `#branch` or `#branch:folder` to select source. Install the corresponding ARM64 executable in `~/dokplaypi/tools/` or on the service PATH. Railpack starts a temporary privileged BuildKit container for each build. Set `BUILDKIT_HOST` in the Dokplaypi service environment to use an existing BuildKit daemon instead. Build tools run on the Pi and can use significant RAM and disk space. Deployment logs contain build output and installation errors.

See the [Nixpacks CLI](https://nixpacks.com/docs/cli) and [Railpack CLI](https://railpack.com/reference/cli) for supported options and setup.
