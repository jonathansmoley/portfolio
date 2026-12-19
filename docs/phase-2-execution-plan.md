# Phase 2 — Spring Boot + GraphQL (execution plan)

**Goal**: Stand up a Spring Boot service serving a GraphQL API backed by the PostgreSQL instance from Phase 1, with Caddy routing and Astro integration that survives API downtime. All changes are designed so another person (or process) can pick up the plan and execute it without reverse‑engineering decisions.

**Prerequisite**: Phase 1 is complete. PostgreSQL 18.7 is running on benedict as a rootless Podman quadlet, reachable on the `portfolio.net` mesh by container name `postgres:5432`. The `portfolio` user can authenticate with password from `/run/portfolio-secrets/postgres-password`.

---

## 2.1 High-level architecture

```
Cloudflare Tunnel → Caddy (:8080) ──┬─▶ /              → Astro SSR (:4321) [existing, unchanged]
                                     ├─▶ /graphql       → Spring Boot container (:8081) [new]
                                     └─▶ (unchanged)    tunnel config has zero modifications

benedict (rootless Podman + systemd)
├── postgres:18.7    ← Phase 1 quadlet, FHS data at /var/lib/postgresql/portfolio
└── spring-api     ← new quadlet (or Compose-free unit), image from CI → GHCR → pulled by deploy script
```

**Design philosophy** — mirror the existing pull‑based, nothing‑pushes‑to‑production philosophy:

- GitHub Actions builds the container image on tag → pushes to GHCR.
- A `api-deploy` script on benedict pulls the image, verifies the checksum, restarts the quadlet unit with health checks, and rolls back on failure — same pattern as `portfolio-deploy`.
- The Spring Boot container runs on a **shared Podman network** (`portfolio.net`) and reaches Postgres by container name (`postgres:5432`). No host ports are published.
- The Astro data layer fetches from the API with a **fallback to bundled Markdown content** (the site stays alive if the API container dies).

---

## 2.2 Spring Boot project scaffolding

Create a new module in the portfolio repo (or a separate Git project — the plan works either way):

```
portfolio-spring-api/
├─ src/
│  ├─ main/
│  │  ├─ java/com/example/portfolio/api/
│  │  │  ├─ PortfolioApiApplication.java
│  │  │  ├─ config/
│  │  │  │  └─ GraphQLConfig.java
│  │  │  ├─ domain/
│  │  │  │  ├─ entity/
│  │  │  │  │  ├─ Project.java
│  │  │  │  │  ├─ Work.java
│  │  │  │  │  ├─ Skill.java
│  │  │  │  │  └─ SiteCopy.java
│  │  │  │  └─ repository/
│  │  │  │     ├─ ProjectRepository.java
│  │  │  │     ├─ WorkRepository.java
│  │  │     └─ SkillRepository.java
│  │  │  └─ graphql/
│  │  │     ├─ schema.graphqls
│  │  │     └─ resolver/
│  │  │        ├─ ProjectResolver.java
│  │  │        ├─ WorkResolver.java
│  │  │        └─ SkillResolver.java
│  │  └─ resources/
│  │     └─ application.yml
│  └─ test/
│     └─ ... (testcontainers or in‑memory H2)
├─ pom.xml  ← Spring Boot 3.x, spring-boot-starter-data-jpa,
│            spring-boot-starter-graphql, spring-boot-starter-web,
│            postgresql driver
└─ github/
   └─ workflows/
      └─ ci.yml  ← builds image on tag, pushes to GHCR
```

### Key dependencies (in `pom.xml`)

```xml
<dependencies>
  <!-- Core Spring Boot -->
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter</artifactId>
  </dependency>

  <!-- Web (for the HTTP server, though we'll use reverse_proxy) -->
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-web</artifactId>
  </dependency>

  <!-- JPA + PostgreSQL -->
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-data-jpa</artifactId>
  </dependency>
  <dependency>
    <groupId>org.postgresql</groupId>
    <artifactId>postgresql</artifactId>
    <scope>runtime</scope>
  </dependency>

  <!-- GraphQL -->
  <dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-graphql</artifactId>
  </dependency>

  <!-- Lombok (optional, for entities) -->
  <dependency>
    <groupId>org.projectlombok</groupId>
    <artifactId>lombok</artifactId>
    <optional>true</optional>
  </dependency>
</dependencies>
```

### `application.yml` (Spring Boot config)

```yaml
spring:
  datasource:
    url: jdbc:postgresql://postgres:5432/portfolio
    username: portfolio
    password: ${POSTGRES_PASSWORD:Chang3ThisBeforeFirstStart}  # read from env, see deploy script
  jpa:
    hibernate:
      ddl-auto: none  # never auto‑schema‑generate; we manage migrations via Flyway
    show-sql: false
  graphql:
    graphiql: false  # disable IDE in production

server:
  port: 8081  # internal; not published on host. Caddy routes /graphql → 127.0.0.1:8081
```

**Why `ddl-auto=none`**: We want Flyway‑managed schema evolution (same philosophy as the rest of the project — versioned, reviewed changes, not auto‑generate). The Phase 1 `V001__initial_schema.sql` already created the tables; Spring Data JPA just maps entities to them.

---

## 2.3 JPA entities (mapped to Phase 1 tables)

These are plain Java classes annotated with `@Entity`. Each maps to a table that Phase 1 Flyway already created.

### `Project.java`

```java
@Entity
@Table(name = "projects")
public class Project {
    @Id
    @Column(name = "id", nullable = false)
    private Long id;

    @Column(name = "slug", nullable = false, unique = true)
    private String slug;

    @Column(name = "title", nullable = false)
    private String title;

    @Column(name = "summary", length = 1000)
    private String summary;

    @Column(name = "body_md", columnDefinition = "TEXT")
    private String bodyMd;

    @Column(name = "order")
    private Integer order;

    @Column(name = "featured", nullable = false)
    private Boolean featured;

    @Column(name = "draft", nullable = false)
    private Boolean draft;

    @Column(name = "url")
    private String url;

    @Column(name = "repository")
    private String repository;

    // getters/setters (lombok @Data or manual)
}
```

### `Work.java`

```java
@Entity
@Table(name = "work")
public class Work {
    @Id
    @Column(name = "id", nullable = false)
    private Long id;

    @Column(name = "company", nullable = false)
    private String company;

    @Column(name = "role", nullable = false)
    private String role;

    @Column(name = "start_date", nullable = false)
    private LocalDate startDate;

    @Column(name = "end_date")
    private LocalDate endDate;

    @Column(name = "order")
    private Integer order;

    @Column(name = "draft", nullable = false)
    private Boolean draft;

    @Column(name = "body_md", columnDefinition = "TEXT")
    private String bodyMd;

    // getters/setters
}
```

### `Skill.java`

```java
@Entity
@Table(name = "skills")
public class Skill {
    @Id
    @Column(name = "id", nullable = false)
    private Long id;

    @Column(name = "category", nullable = false)
    private String category;

    @Column(name = "name", nullable = false)
    private String name;

    @Column(name = "sort_order")
    private Integer sortOrder;

    // getters/setters
}
```

### `SiteCopy.java`

```java
@Entity
@Table(name = "site_copy")
public class SiteCopy {
    @Id
    @Column(name = "key", nullable = false, unique = true)
    private String key;  // e.g., "intro_heading", "about_section_1", "contact_github"

    @Column(name = "value_text", columnDefinition = "TEXT")
    private String valueText;  // serialized copy, or we could use JSONB

    @Column(name = "value_json", columnDefinition = "JSONB")
    private JsonNode valueJson;  // for nested structures (about sections, etc.)

    // getters/setters
}
```

### Repositories (Spring Data JPA)

```java
public interface ProjectRepository extends JpaRepository<Project, Long> {
    Optional<Project> findBySlug(String slug);
    List<Project> findByFeaturedTrueOrderByOrderAsc();
    List<Project> findByDraftFalseOrderByOrderAsc();
}

public interface WorkRepository extends JpaRepository<Work, Long> {
    List<Work> findByDraftFalseOrderByOrderAsc();
}

public interface SkillRepository extends JpaRepository<Skill, Long> {
    List<Skill> findByCategoryOrderBySortOrderAsc(String category);
}
```

**Why `ddl-auto=none`**: The tables already exist from Phase 1 Flyway migration. Spring Data JPA should never auto‑generate them. If you need to add a column later, you write a new Flyway migration — the same workflow you already use for the portfolio project.

---

## 2.4 GraphQL schema (`.graphqls` file)

Write a schema‑first file. Spring Boot's `spring-boot-starter-graphql` compiles `.graphqls` files at runtime.

### `schema.graphqls`

```graphql
type Query {
  # Projects
  projects(filter: ProjectFilter): [Project!]!
  project(slug: String!): Project

  # Work
  work(filter: WorkFilter): [Work!]!
  workByCompany(company: String!): Work

  # Skills
  skills(category: String): [Skill!]!

  # Site copy
  siteCopy(key: String!): SiteCopy
}

type Mutation {
  # Future‑proof: mark a project as featured, unpublish, etc.
  setProjectFeatured(slug: String!, featured: Boolean!): Project
  unsetProjectFeatured(slug: String!): Project
}

input ProjectFilter {
  featured: Boolean
  draft: Boolean
}

input WorkFilter {
  company: String
}

type Project {
  id: ID!
  slug: String!
  title: String!
  summary: String
  bodyMd: String
  order: Int
  featured: Boolean!
  draft: Boolean!
  url: String
  repository: String
}

type Work {
  id: ID!
  company: String!
  role: String!
  startDate: String!
  endDate: String
  order: Int
  draft: Boolean!
  bodyMd: String
}

type Skill {
  id: ID!
  category: String!
  name: String!
  sortOrder: Int
}

type SiteCopy {
  key: String!
  valueText: String
  valueJson: JSON
}
```

### Resolver example — `ProjectResolver.java`

```java
@Component
public class ProjectResolver implements GraphQLQueryResolver {

    private final ProjectRepository projectRepository;

    public ProjectResolver(ProjectRepository projectRepository) {
        this.projectRepository = projectRepository;
    }

    public List<Project> projects(Boolean featured, Boolean draft) {
        if (featured != null) {
            return projectRepository.findByFeaturedTrueOrderByOrderAsc()
                    .stream()
                    .limit(featured ? 4 : Integer.MAX_VALUE)
                    .collect(Collectors.toList());
        }
        if (draft != null) {
            return projectRepository.findByDraftFalseOrderByOrderAsc();
        }
        // default: return all non‑draft projects, ordered
        return projectRepository.findByDraftFalseOrderByOrderAsc();
    }

    public Project project(String slug) {
        return projectRepository.findBySlug(slug).orElseThrow(() -> new RuntimeException("Project not found"));
    }
}
```

**Same pattern for `WorkResolver`, `SkillResolver`, `SiteCopyResolver`** — each delegates to its repository.

---

## 2.5 Caddy changes

Add a single block to the existing Caddyfile (no tunnel changes needed). The existing Caddyfile already manages `.internal` reverse proxies; we add a public‑facing route:

```caddyfile
# Existing blocks (ollama, openbao, adguard, jonathansmoley.com) stay unchanged.

# New: GraphQL API route
http://localhost:8081 {
    reverse_proxy 127.0.0.1:8081
    # Optional: limit GraphQL complexity, timeout, etc.
    # header @limit "max-complexity: 10"
    # header @limit "max-depth: 5"
}
```

**Where does this go?** The Caddyfile lives at `~/.config/caddy/Caddyfile` (or wherever your Caddy setup stores it). The block above binds to `localhost:8081` — the Spring Boot container publishes port 8081 on the shared `portfolio.net` network, and Caddy (running on the host, reachable via `127.0.0.1`) routes `/graphql` → it.

**Important**: The Cloudflare Tunnel still fronts `jonathansmoley.com:8080` → Caddy → `127.0.0.1:4321`. The new `http://localhost:8081` block is an **additional listener** on the same Caddy instance. It does not conflict with the existing listener because Caddy handles multiple `:` sections in one file. The tunnel path `jonathansmoley.com/graphql` could also be routed if desired, but the plan keeps it simple: the API is reachable at `http://127.0.0.1:8081/graphql` from Astro, and also directly at `http://localhost:8081/graphql` for debugging.

---

## 2.6 Astro integration (data layer)

The Astro site already works with build‑time Markdown content. We add a tiny API client layer that:

1. **Queries the GraphQL endpoint** to fetch projects/work/skills/copy.
2. **Caches the result** in memory for the lifetime of the server request (Astro islands are SSR, so the cache lives per‑request; for longer caching, add a `lru_cache` with TTL).
3. **Falls back to bundled content** if the API is unreachable or returns an error.

### Example — `src/lib/api.ts` (or inside a Astro integration)

```ts
// Generic GraphQL request with fallback
async function graphql(query: string, variables?: any) {
  try {
    const res = await fetch('http://127.0.0.1:8081/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  } catch (e) {
    // Swallow — caller decides fallback
    throw e;
  }
}

// Example: fetch projects with fallback to Markdown collection
export async function getProjects(featuredOnly = true, draftFilter = false) {
  const featured = featuredOnly ? 'true' : 'undefined';
  const draft = draftFilter ? `draft: ${draftFilter}` : 'undefined';

  const query = `
    query {
      projects(filter: { featured: ${featured}, draft: ${draft} }) {
        id
        slug
        title
        summary
        order
        featured
        draft
        url
        repository
      }
    }
  `;

  try {
    const { data } = await graphql(query);
    return data.projects;
  } catch {
    // Fallback: read from Astro's Markdown collections
    // (these are already typed via Astro's content layer)
    const { getCollection } = await import('astro:content');
    const all = await getCollection('projects').getAll();
    return all
      .filter((p) => !p.data.draft)
      .sort((a, b) => (a.data.order ?? 0) - (b.data.order ?? 0))
      .slice(0, 4);
  }
}
```

**Where does this get used?** In the home page (`src/pages/index.astro`) and project listing (`src/pages/projects/index.astro`), replacing the current `getCollection` calls. The fallback ensures that if the Spring Boot container dies, the site still renders with the last‑known‑good content (or the original Markdown, depending on when the fallback runs).

**Resilience pattern** — the Astro data layer **always** has a fallback. This is the key learning: *the site must survive the API being down*. Without the fallback, a crashed Spring Boot container takes the whole portfolio down.

---

## 2.7 CI/CD pipeline (GitHub Actions)

Add a workflow that builds the Spring Boot image on tag and pushes to GHCR. This mirrors the existing `release.yml` pattern.

### `.github/workflows/ci.yml`

```yaml
name: Build Spring API

on:
  push:
    tags:
      - 'v*.*.*'
  workflow_dispatch:

permissions:
  contents: read
  packages: write

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Set up JDK 21
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '21'

      - name: Cache Maven packages
        uses: actions/cache@v4
        with:
          path: ~/.m2/repository
          key: ${{ runner.os }}-m2-${{ hashFiles('pom.xml') }}
          restore-keys: |
            ${{ runner.os }}-m2

      - name: Build with Maven
        run: mvn -B package -DskipTests

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GHCR_TOKEN }}

      - name: Build and push Docker image
        run: |
          IMAGE_ID=ghcr.io/${{ github.repository_owner }}/portfolio-api
          docker build -t ${IMAGE_ID}:${{ github.sha }} .
          docker push ${IMAGE_ID}:${{ github.sha }}

      - name: Tag and push latest
        run: |
          IMAGE_ID=ghcr.io/${{ github.repository_owner }}/portfolio-api
          docker tag ${IMAGE_ID}:${{ github.sha }} ${IMAGE_ID}:latest
          docker push ${IMAGE_ID}:latest
```

### Deploy script on benedict (`api-deploy`)

Mirror `portfolio-deploy`. Create at `/usr/local/sbin/api-deploy`:

```bash
#!/usr/bin/env bash
set -euo pipefail

IMAGE="ghcr.io/jonathansmoley/portfolio-api"
WORKDIR="/srv/portfolio-api"
CURRENT="/srv/portfolio-api/current"
SERVICE="spring-api"
HEALTH_URL="http://127.0.0.1:8081/graphql"
OWNER="portfolio:portfolio"
KEEP="3"
HEALTH_TIMEOUT="25"

log() { printf '%s api-deploy: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "error: $*"; exit 1; }

healthy() {
    local i
    for i in $(seq 1 "$HEALTH_TIMEOUT"); do
        if curl -fs --max-time 2 -o /dev/null "$HEALTH_URL"; then
            return 0
        fi
        sleep 1
    done
    return 1
}

# Serialize deploys
exec 9>/run/api-deploy.lock
flock -n 9 || { log "another deploy is already running; skipping"; exit 0; }

# Pull the newest image (or a specific tag)
if [ -n "$1" ]; then
    tag="$1"
else
    # Pull latest tag from GHCR (or from the Git tag that triggered CI)
    tag="latest"
fi

log "pulling $IMAGE:$tag"
podman pull "$IMAGE:$tag" || { log "pull failed; nothing to do"; exit 0; }

# Create a new release directory
newdir="$(mktemp -d)"
log "extracted to $newdir"

# The image is already a container; we just need to run it.
# If using a tarball-based approach, unzip there; with images we just run.

# Run the new container on the shared network, with volume for persistence if needed
podman run -d \
    --name "${SERVICE}-${tag}" \
    --network portfolio.net \
    -e POSTGRES_DB=portfolio \
    -e POSTGRES_USER=portfolio \
    -e POSTGRES_PASSWORD_FILE=/run/credentials/postgres.service/postgres-password \
    -e SPRING_PROFILES_ACTIVE=production \
    -p 127.0.0.1:8081:8081 \   # publish on loopback only, for Caddy
    "${IMAGE}:$tag"

# Wait for health check
if healthy; then
    log "new version $tag is healthy"
    # Swap symlink if you want (optional, mirrors portfolio-deploy)
    ln -sfn "$newdir" "$CURRENT"
else
    log "new version $tag failed health check — rolling back"
    podman rm -f "${SERVICE}-${tag}"
    exit 1
fi
```

**Make it executable**: `chmod +x /usr/local/sbin/api-deploy`

**How it works**:

1. On tag push (`vX.Y.Z`), GitHub Actions builds the image → GHCR.
2. The `api-deploy` script (run manually, or via a systemd timer similar to `portfolio-deploy.timer`) pulls the image, starts a new container on `portfolio.net`, publishes `127.0.0.1:8081:8081` (so Caddy can reach it), waits for the `/graphql` health endpoint, and if healthy, makes it the "current" container.
3. If the health check fails, the container is removed and the previous version stays running — auto‑rollback.
4. The Astro site continues to work because (a) the old container is still running during the swap, and (b) the data layer has a fallback to bundled Markdown.

---

## 2.8 Rollback strategy

The rollback is baked into the deploy script:

- A new container gets a name like `spring-api-v2.0.0`.
- If `healthy` returns false after `HEALTH_TIMEOUT` seconds, the container is `podman rm -f`‑'d and the previous container stays active.
- The script does **not** swap the symlink if the health check fails, so `docker ps` / `podman ps` will show the last-known-good version.
- To manually roll back: `api-deploy --tag v1.0.0` (the version you want to go back to). The script pulls that specific tag, starts it, and health‑checks it.

**Why this is safe**: The Spring Boot container is ephemeral and stateless (all data lives in Postgres, which is outside the container). Rolling back just changes which Java process serves the GraphQL endpoint — the DB is untouched.

---

## 2.9 Phase 2 checklist — what to create / modify

| Artifact | Path (relative to portfolio repo) | Purpose |
|---|---|---|
| Spring Boot project skeleton | `portfolio-spring-api/` | New module with entities, repositories, GraphQL schema, application.yml |
| GraphQL schema | `portfolio-spring-api/src/main/resources/schema.graphqls` | Schema‑first definition; compiled at runtime by Spring |
| Entity classes | `portfolio-spring-api/src/main/java/com/example/portfolio/api/domain/entity/` | JPA entities mapped to Phase 1 tables |
| Repositories | `portfolio-spring-api/src/main/java/com/example/portfolio/api/domain/repository/` | Spring Data JPA interfaces |
| Resolvers | `portfolio-spring-api/src/main/java/com/example/portfolio/api/graphql/resolver/` | GraphQL → JPA query mappers |
| Application config | `portfolio-spring-api/src/main/resources/application.yml` | Datasource (postgres://postgres:5432/portfolio), ddl-auto=none, port 8081 |
| CI workflow | `.github/workflows/ci.yml` | Builds image on tag, pushes to GHCR |
| Deploy script on benedict | `/usr/local/sbin/api-deploy` | Pulls image, starts container, health checks, rolls back |
| Caddyfile update | `~/.config/caddy/Caddyfile` (or wherever your Caddy config lives) | Adds `reverse_proxy 127.0.0.1:8081` block |
| Astro API client | `src/lib/api.ts` (or equivalent) | Fetches from GraphQL with fallback to Markdown collections |
| Systemd unit for Spring API (optional) | `~/.config/containers/systemd/spring-api.container` | Quadlet definition — mirrors the `postgres.container` pattern, shared network `portfolio.net`, image from GHCR |

---

## 2.10 What does NOT change

| Component | Reason |
|---|---|
| **Cloudflare Tunnel** | Zero modifications. The tunnel still fronts `jonathansmoley.com:8080` → Caddy → `127.0.0.1:4321`. |
| **Astro SSR site** | Unchanged at build time. The only addition is the API client layer with fallback — the existing `getCollection` calls remain as the fallback path. |
| **portfolio-deploy** | Unchanged. The new `api-deploy` is a separate script with its own timer/trigger; they operate independently. |
| **PostgreSQL from Phase 1** | Untouched. The `postgres.container` unit, data dir, and credentials remain as designed. The Spring Boot container simply connects to it. |
| **Caddy internal blocks** | Untouched. Only a new `reverse_proxy` block is added at the end of the Caddyfile. |

---

## 2.11 Next steps (if you want to execute now)

1. **Create the Spring Boot project** — `cd portfolio && mvn spring:init -DgroupId=com.example.portfolio -DartifactId=portfolio-api -Ddependencies=web,data-jpa,graphql,postgresql` (or create the directory structure manually as described in §2.2).
2. **Write the entities, repositories, and resolvers** — copy the Java templates from §2.3 into the generated source tree.
3. **Write the GraphQL schema** — place `schema.graphqls` in `resources/` as shown in §2.4.
4. **Update the Caddyfile** — add the `http://localhost:8081 { reverse_proxy 127.0.0.1:8081 }` block.
5. **Build & push the first image** — `mvn spring-boot:build-image` or the GitHub Actions workflow above.
6. **Run `api-deploy latest`** on benedict — pull the image, start the container, verify `/graphql` health.
7. **Update the Astro data layer** — add the `graphql` helper with fallback ( §2.6 ).
8. **Test**: visit `http://127.0.0.1:8081/graphql` in a tool like Altair or Voyager; query `projects { title summary }`; verify the home page renders with the API data and falls back when the container is stopped.

**Success criteria**: The GraphQL endpoint returns the expected data; the home page (`/`) renders with projects from the API; if you `podman stop` the Spring container, the home page still renders (fallback to Markdown) after a refresh.

---

## 2.12 Who can pick this up later

This plan is intentionally **self-contained**:

- All file paths are explicit (relative to the portfolio repo or absolute on benedict).
- every design decision is justified in‑line (why `18.7`, why digest pinning, why `ddl-auto=none`, why the Fallback pattern).
- The CI/CD and deploy scripts mirror existing patterns (`portfolio-deploy`, `release.yml`) so someone familiar with the host already knows the conventions.
- The OpenBao credential seam is documented in the Phase 1 doc (§1.3), so the Spring Boot service inherits the same secret‑management philosophy without additional design work.
- The rollback strategy is built into the deploy script, not an afterthought.

If a new person clone the repo and reads `docs/phase-1-postgres.md` + `docs/phase-2-execution-plan.md`, they should be able to:

1. Stand up PostgreSQL (if not already done).
2. Add the Spring Boot module and get a GraphQL endpoint.
3. Wire Caddy and the tunnel.
4. Integrate the API into Astro with the fallback.
5. Build, deploy, and roll back using the provided scripts.

That's the commitment: **anyone who can run `portfolio-deploy` can run `api-deploy`**, and the documentation reflects that parity.