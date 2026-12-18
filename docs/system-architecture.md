# System Architecture

This document provides a high-level overview of the system architecture for Converge.

## Architectural Principles

- **Client-Server Model:** Converge is a web-based client-server application.
- **Source of Truth:** Redmine is the single source of truth for all issue data. The local database is considered an operational cache.
- **Security:** Security is a key consideration. API keys are encrypted at rest and are never exposed to the client.

## High-Level Diagram

```ascii
                 ┌───────────────────┐
                 │   User's Browser  │
                 └─────────┬─────────┘
                           │ (HTTPS)
                           ▼
┌─────────────────────────────────────────────┐
│                Next.js Server               │
│                                             │
│ ┌───────────────┐      ┌──────────────────┐ │
│ │  Web Frontend │◀───▶ │   API Routes     │ │
│ │ (React Server │      │  (Next.js)       │ │
│ │  Components)  │      └─────────┬────────┘ │
│ └───────┬───────┘                │          │
│         │                        │          │
│         ▼                        │          │
│ ┌────────────────┐               │ (Prisma) │
│ │ Sync Queue     │               ▼          │
│ │ (IndexedDB)    │◀──────┐ ┌────────────────┐│
│ └───────┬────────┘       │ │ Push Subs      ││
│         │                │ └────────────────┘│
│         ▼                │ ┌────────────────┐│
│ ┌────────────────┐       │ │ Issues Cache   ││
│ │ Service Worker │───────┘ └────────────────┘│
│ └────────────────┘                           │
└─────────────────────────────────────────────┘
│                                             │
│  ┌───────────────┐      ┌────────────────┐  │
│  │ Sync Poller   │      │ Log Poller     │  │
│  │ (Leader Lock) │      │ (Leader Lock)  │  │
│  └───────────────┘      └────────────────┘  │
└─────────────────────────────────────────────┘
          │                        │
          │                        │ (Streamline API)
          ▼                        ▼
┌───────────────────┐      ┌───────────────────┐
│   Redmine Server  │      │ Streamline Server │
└───────────────────┘      └───────────────────┘
```

## Components

### 1. Web Frontend

- **Framework:** [Next.js](https://nextjs.org/) with the App Router.
- **Rendering:** Uses React Server Components for rendering the UI.
- **Functionality:** Provides the user interface for viewing and interacting with Redmine issues.

### 2. API Routes

- **Framework:** Next.js API Routes.
- **Functionality:**
  - Exposes endpoints for session management, issue data, mutations, synchronization, time-entry lifecycle operations, attachments, and
    relations.
  - **AI Tool Calls:** Provides endpoints for LLM-driven actions (`/api/chat`, `/api/chat/execute-tools`) with a multi-step confirmation loop.
  - Enforces rate limiting on mutation endpoints.
- **Validation:** Zod schemas are used to validate incoming request data.

### 3. Database

- **Engine:** PostgreSQL (production) / SQLite (local development).
- **ORM:** [Prisma](https://www.prisma.io/) is used for database access.
- **Purpose:** Acts as an operational cache for Redmine data to provide fast reads for the user. It is not the source of truth.

### 4. Synchronization Service

- **Implementation:** An in-process poller that runs within the Next.js server.
- **Polling:** Periodically fetches data from the Redmine API to keep the local cache up to date. The default polling interval is 5 minutes.
- **Synced Redmine surfaces:** `issues`, `issue_statuses`, enumerations (time entry activities + issue priorities), issue `attachments`, issue `relations`,
  `allowed_statuses`, and `children`.
- **Leader Lock:** A leader lock mechanism is used to ensure that only one instance of the poller is active at a time in a multi-instance environment.
  The lock is periodically renewed during long-running sync ticks to prevent concurrent duplicate syncs.
- **WakaTime Sync:** When `WAKATIME_API_KEY` is set, the poller fetches daily WakaTime coding summaries and correlates them with local issues.
- **Odysseus Calendar Meetings:** When `ODYSSEUS_BASE_URL` and `ODYSSEUS_API_TOKEN` are set, the poller fetches calendar meeting durations
  and logs them as time entries on recurring ticket series via fuzzy summary-to-series matching.
- **Event Bus:** Dashboard refreshes on a single `sync.tick.completed` event-bus signal rather than per-issue update events, avoiding UI thrash during large
  sync runs.

### 5. Streamline Log Poller

- **Implementation:** A dedicated in-process poller for auto-fetching logs from the Streamline API.
- **Polling:** Periodically fetches MBU logs, Server Side Rules logs, and Traces from Streamline. Default interval is 5 minutes.
- **Leader Lock:** Uses a separate leader lock (`streamline-log-poller`) to ensure only one instance runs the log fetcher.
- **Upsert Behavior:** Records are upserted by `id + environment + host`, so duplicate records are automatically skipped.
- **Tables populated:** `MbuLog`, `ServerSideRulesLog`, `Trace`.
- **Viewing logs:** Available in the `/heimdall` dashboard.

### 6. PWA Sync Queue

- **Implementation:** Client-side persistence using IndexedDB (via `idb` library).
- **Queuing:** All mutations (status, time, comments) check `navigator.onLine`. If offline, they are enqueued with type/payload/timestamp.
- **Service Worker:** Listens for `sync` events (Background Sync API). When triggered, it flushes the IndexedDB queue to the backend.
- **Fallbacks:** The UI also attempts to flush the queue on manual "online" events or periodic check intervals.

### 7. Push Notification Service

- **Lifecycle:** Users subscribe via browser prompts; VAPID tokens are stored in the `PushSubscription` table.
- **Server:** A `web-push` utility handles payload encryption and delivery to browser push services (FCM, Autopush, etc.).
- **Triggers:** Automated triggers in `sync.ts` fire notifications for new assignments or critical status changes.

## Technology Stack

- **Framework:** Next.js App Router
- **Database:** Prisma Client + PostgreSQL (production), SQLite (local dev)
- **Validation:** Zod
- **Synchronization:** In-process sync poller with a leader lock
- **AI Tool Calls:** Multi-step confirmation loop using OpenAI-format function calling

## AI Tool-Calling Architecture

The AI assistant at `/chat` uses a structured tool-calling implementation to perform Redmine actions.

### 1. Tool Engine (`src/lib/ai-tools.ts`)

Defines Redmine operations (update status, log time, close issue) in OpenAI-compatible JSON Schema. It includes a dispatcher that executes these
calls via `RedmineClient` after validation.

### 2. Confirmation Loop

The assistant runs up to four rounds of tool calls with at most three calls per round. A final answer can follow the last lookup. Heimdall searches require `ops:view` and return event metadata and error categories. Raw trace bodies stay in Heimdall.

1. The server stores proposed changes on the assistant message with a ten-minute expiry. The client displays a preview and sends only the message ID and decision.
2. The server checks ownership, expiry and the Redmine connection. An atomic update claims the pending proposal before execution. The tool executor checks current role permissions for each operation. An interrupted claim cannot be replayed.

CLIProxyAPI uses the configured chat model and streams text and tool arguments. The assistant records the actual provider, model, elapsed time and available token counts. Set `CHAT_OLLAMA_FALLBACK=false` to disable the default retry through Ollama. Aborted streams and streams that already emitted text do not retry through Ollama.

## Production Considerations

For larger-scale production environments, consider the following enhancements:

- **Database:** Already migrated to PostgreSQL for production (see [POSTGRES_MIGRATION.md](POSTGRES_MIGRATION.md)).
- **Synchronization:** The in-process poller with leader lock works well for single-instance deployments. For multi-instance deployments, consider external
  scheduling (e.g., a cron job, or a service like `node-cron` running in a separate container).
