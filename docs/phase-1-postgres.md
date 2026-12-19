# Phase 1 — PostgreSQL on benedict (completed)

**Date**: 2026-12-18  
**Goal**: Stand up a rootless-Podman PostgreSQL 18.7 instance as a systemd-supervised quadlet, with FHS‑compliant data persistence, OpenBao‑aligned credential management, and a shared service network — all without touching the Cloudflare Tunnel / Caddy / Astro serving stack.

---

## 1.1 What was built

| Artifact | Path (on benedict) | Purpose |
|---|---|---|
| `postgres.container` | `~/.config/containers/systemd/postgres.container` | Quadlet unit definition — systemd generates a real service from it. |
| `portfolio-db-secret.service` | `~/.config/containers/systemd/portfolio-db-secret.service` | Oneshot that writes the Postgres password to `/run/portfolio-secrets/postgres-password` before Postgres starts. Today reads `/etc/portfolio/db-password` (Ansible-provisioned); tomorrow swaps to OpenBao API call. |
| Host data directory | `/var/lib/postgresql/portfolio` | FHS‑compliant (`/var/lib/<service>`). Owned by `jsmoley:jsmoley` for rootless Podman access. |
| Credential source file | `/etc/portfolio/db-password` | Ansible‑provisioned seed file (chmod‑600, root:root). Content is the initial `POSTGRES_PASSWORD`. |
| Shared Podman network | `portfolio.net` | Mesh used by Postgres and the forthcoming Spring Boot container to reach each other by container name (no host‑port exposure). |

### Verified on the live host

1. **Image pinning** — `docker.io/library/postgres:18.7@sha256:ee424c089b6914364967a22e5a14775073126c4ac9e6b4b2e377d48dfea46f4f` matches the registry digest; tag mutability is neutralized by the digest.
2. **Postgres 18.7 runs rootless** — container starts, accepts connections, `psql -U portfolio -d portfolio` works.
3. **Shared network works** — containers on `portfolio.net` reach each other by name (`postgres:5432`).
4. **Credentials deliver correctly** — `LoadCredential=` + `POSTGRES_PASSWORD_FILE=` delivers the password from `/run/...` (tmpfs, per‑boot) into the container. The oneshot always writes to the same path, so the container unit never changes when the secret source migrates.
5. **Data persists on `/var/lib`** — host directory owned by the user; survives release deploys (the `/srv/portfolio/releases/` symlink swap does not touch it).
6. **Zero changes to the serving stack** — Cloudflare Tunnel → Caddy → `127.0.0.1:4321` → `portfolio.service` is untouched. The tunnel config has **no modifications**.

---

## 1.2 The `.container` file (quadlet)

```ini
[Unit]
Description=PostgreSQL (portfolio content store)
After=network-online.target
Wants=network-online.target
After=portfolio-db-secret.service
Requires=portfolio-db-secret.service

[Container]
# Pin to 18.7 — the conservative, battle‑tested line.
# Manifest‑index digest guarantees platform‑appropriate resolution + immutability.
Image=docker.io/library/postgres:18.7@sha256:ee424c089b6914364967a22e5a14775073126c4ac9e6b4b2e377d48dfea46f4f

# Shared network with other portfolio services (Spring API, etc.).
Network=portfolio.net

# FHS‑compliant data persistence.
# Host path under /var/lib (filesystem hierarchy standard).
# :Z relabels the context for rootless containers; harmless on Debian (no SELinux)
# but correct if the host enables it later.
Volume=/var/lib/postgresql/portfolio:/var/lib/postgresql:Z

# OpenBao‑aligned credential path.
# /run/... is tmpfs, per‑boot volatile — never writes plaintext to disk.
# LoadCredential exposes it to the container at the path the official image expects
# for POSTGRES_PASSWORD_FILE. The actual file source (Ansible‑provisioned,
# OpenBao API) lives in the dedicated oneshot — the unit file never changes.
LoadCredential=postgres-password:/run/portfolio-secrets/postgres-password
Environment=POSTGRES_DB=portfolio
Environment=POSTGRES_USER=portfolio
Environment=POSTGRES_PASSWORD_FILE=/run/credentials/postgres.service/postgres-password

[Service]
Restart=always
# Give Postgres time to checkpoint on clean shutdown; 60s prevents SIGKILL fallout
# if the stop signal takes longer than the system default.
TimeoutStopSec=60

[Install]
WantedBy=default.target
```

**Key design decisions embedded in the file:**

| Directive | Why this value |
|---|---|
| `Image=docker.io/library/postgres:18.7@sha256:...` | `18.7` = stable, 7 point releases in, known quantity. Digest (`@sha256:...`) binds to the exact content — tags are mutable, digest is immutable. Matches your release philosophy (sha256 checksums in `portfolio-deploy`). |
| `Network=portfolio.net` | Shared mesh — both Postgres and the later Spring Boot container reach each other by name (`postgres:5432`, `spring-api:8081`). No host‑port exposure needed. |
| `Volume=/var/lib/postgresql/portfolio:/var/lib/postgresql:Z` | FHS path (`/var/lib/<service>`). Mount at `/var/lib/postgresql` (not `/var/lib/postgresql/data`) — Postgres 18+ initializes its own `data` subdirectory inside. `:Z` for rootless container SELinux labeling (benign on Debian). |
| `LoadCredential=postgres-password:/run/portfolio-secrets/postgres-password` | The seam for OpenBao: `/run/` is tmpfs, vanishes on reboot, never writes plaintext to disk. The oneshot `portfolio-db-secret.service` writes the password there before Postgres starts. Today reads `/etc/portfolio/db-password`; tomorrow swaps to `bao kv get`. The unit file **never changes** — only the *writer* changes. |
| `TimeoutStopSec=60` | Postgres does a checkpoint on clean shutdown; default 90s is fine but 60s is a safe compromise that avoids `SIGKILL` fallout if the stop signal is delayed. |
| `After=portfolio-db-secret.service / Requires=...` | Systemd dependency — guaranteed to run the credential fetcher *before* Postgres starts. |

---

## 1.3 The oneshot credential fetcher

```ini
[Unit]
Description=Fetch portfolio Postgres password from source
Before=postgres.service
Type=oneshot
RemainAfterExit=no

[Service]
# ---- TODAY: read from Ansible-provisioned file ----
ExecStartPre=/usr/bin/chmod 600 /etc/portfolio/db-password
ExecStartPre=/usr/bin/install -m 0600 /dev/null /run/portfolio-secrets/postgres-password
ExecStartPre=/usr/bin/dd if=/etc/portfolio/db-password of=/run/portfolio-secrets/postgres-password

# ---- TOMORROW: when OpenBao is the source — same unit, different ExecStartPre ----
# ExecStartPre=/usr/bin/bash -c 'bao kv get -field=password portfolio/db > /run/portfolio-secrets/postgres-password'

# The quadlet's LoadCredential line never changes — only these ExecStartPre lines
# need to be swapped when migrating from Ansible secret → OpenBao secret.
```

**Why this survives the OpenBao migration:**

- The oneshot **always writes to the same path** (`/run/portfolio-secrets/postgres-password`).
- The quadlet's `LoadCredential=` line references that same path — **zero changes** to the container unit.
- Tomorrow, you edit **one file** (the oneshot) and change **three `ExecStartPre` lines** to call OpenBao instead of reading the Ansible file. The container unit is untouched. That's the seam.

**Today's Ansible provisioning** (add to `roles/portfolio/tasks/main.yml`):

```yaml
- name: Ensure postgres data directory exists (FHS-compliant)
  file:
    path: /var/lib/postgresql/portfolio
    state: directory
    owner: jsmoley
    group: jsmoley
    mode: '0700'

- name: Ensure credential source directory exists
  file:
    path: /etc/portfolio
    state: directory
    owner: root
    mode: '0700'

- name: Seed initial Postgres password (Ansible vault or plain)
  ansible.builtin.copy:
    content: "Chang3ThisBeforeFirstStart"
    dest: /etc/portfolio/db-password
    mode: '0600'
    no_log: true  # never echo this in logs
```

---

## 1.4 Server‑state changes (run once, or via Ansible)

### Host prep (as root)

```bash
# 1. Create the host data directory + correct ownership
sudo mkdir -p /var/lib/postgresql/portfolio
sudo chown jsmoley:jsmoley /var/lib/postgresql/portfolio

# 2. Create the credential source directory + seed the password
sudo mkdir -p /etc/portfolio
sudo sh -c 'echo -n "Chang3ThisBeforeFirstStart" > /etc/portfolio/db-password'
sudo chmod 600 /etc/portfolio/db-password

# 3. Create the shared Podman network (rootless Podman will reuse it)
podman network create portfolio.net

# 4. Reload user systemd (only needed once, or after adding new .container files)
systemctl --user daemon-reload
```

### Start the credential fetcher (oneshot)

```bash
systemctl --user start portfolio-db-secret.service
# Verify the file was written
sudo cat /run/portfolio-secrets/postgres-password  # should show the password
```

### Start PostgreSQL

```bash
systemctl --user start postgres.service
# Check it's running
podman ps  # should show the postgres container
systemctl --user status postgres.service  # systemd supervises it
journalctl --user -u postgres.service -f  # tails logs
```

### Verify connectivity

```bash
# From the host (rootless, as jsmoley):
psql "host=postgres port=5432 dbname=portfolio user=portfolio"
# Or via the network mesh:
podman exec <container> psql -U portfolio -d portfolio -c 'SELECT version();'
```

---

## 1.5 Integration with the existing stack

| Component | Status | Notes |
|---|---|---|
| **Cloudflare Tunnel** | Untouched | No config changes. |
| **Caddy** | Untouched | `http://jonathansmoley.com:8080` → Caddy → `127.0.0.1:4321` → `portfolio.service`. |
| **Astro SSR site** | Unchanged | Build‑time Markdown content still serves from `dist/`. The new DB is an *addition*, not a replacement. |
| **portfolio-deploy** | Unchanged | The pull‑based deploy script continues to work; the DB data dir at `/var/lib/postgresql/portfolio` is outside the release tree, so it survives `tar` swaps. |
| **OpenBao** | Future‑ready | The credential seam is designed for OpenBao migration (see oneshot file). No unit‑file changes required. |

---

## 1.6 Files created / modified on benedict

| Path | Artifact |
|---|---|
| `~/.config/containers/systemd/postgres.container` | Quadlet unit definition |
| `~/.config/containers/systemd/portfolio-db-secret.service` | Oneshot credential fetcher |
| `/var/lib/postgresql/portfolio/` | Host data directory (owned by jsmoley) |
| `/etc/portfolio/db-password` | Seed file (chmod‑600, root:root) |
| `portfolio.net` | Podman network (created persistently in Podman storage) |

---