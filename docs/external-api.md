# External Tickets API

REST API for fetching Redmine tickets from external systems like n8n, Zapier, or custom integrations.

## Overview

The External Tickets API provides access to tickets stored in Converge. It supports:
- Fetching by Redmine ID
- Semantic search (subject/description)
- Filtering by status, project, assignee
- Pagination
- Creating local tickets and updating existing ones (see [Write Endpoints](#write-endpoints) below — this is not a read-only API)

## Authentication

### API Key (Recommended for n8n/Zapier)

Pass the key in the `X-API-Key` header. A key in the query string is not accepted: URLs end up in access logs, proxy logs and browser history.

```bash
curl -H "X-API-Key: your-api-key" "https://your-server/api/external/tickets"
```

Each integration is a named client in `EXTERNAL_API_CLIENTS`, a JSON array. A client has its own keys, the operations it may perform, and the one Converge user it acts for, named by Redmine server and Redmine user id:

```bash
EXTERNAL_API_CLIENTS='[
  {"name": "n8n", "keys": ["<32+ random characters>"], "scopes": ["tickets:read", "tickets:create"],
   "redmineBaseUrl": "https://redmine.example.com", "redmineUserId": 42}
]'
```

- `keys`: at least 32 characters each (`openssl rand -hex 32`), and no key may belong to two clients.
- `scopes`: `tickets:read`, `tickets:create`, `tickets:update`, `correlation:read`, `correlation:run`, `recurring-tickets:read`, `recurring-tickets:run`, `sync:read`, `sync:run`, `wakatime:read`, `wakatime:sync`, `logs:read`, `slack:read`, `slack:notify`. A key without the scope a route needs gets `403`.
- `redmineBaseUrl` and `redmineUserId`: the user the key acts for. A key reads and changes only that user's data; another user's ticket is `404`. Writes that reach Redmine also need that user's Redmine connection to be on `redmineBaseUrl` (otherwise `403`). Converge learns a user's Redmine id when they sign in, so a user who has not signed in since this was introduced gets `503` until they do.
- One invalid entry disables every key and logs `external_api.config_invalid`. `EXTERNAL_API_KEYS`, the old unscoped list, is no longer read.

**Rotating a key:** add the new key to the client's `keys`, restart, move the integration to the new key, then remove the old key and restart again. Requests with either key work in between.

### Session (For browser testing)

If no API key is provided, the API accepts authenticated session cookies.

## Endpoints

### List/Search Tickets

```
GET /api/external/tickets
```

**Query Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `search` | string | Search in subject and description |
| `redmineId` | number | Get specific ticket by Redmine ID |
| `status` | string | Filter by status name |
| `project` | string | Filter by project name (partial match) |
| `assignee` | string | Filter by assignee name (partial match) |
| `limit` | number | Max results (default: 20, max: 100) |
| `offset` | number | Pagination offset (default: 0) |

**Examples:**

```bash
# Get ticket by Redmine ID
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets?redmineId=1234"

# Search tickets
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets?search=login+bug"

# Filter by status
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets?status=In+Progress"

# Filter by project
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets?project=Backend"

# Pagination
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets?limit=50&offset=0"
```

### Get Single Ticket

```
GET /api/external/tickets/{id}
```

**Path Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | string | Local ID (cuid), Redmine issue ID (number), or local issue number in `L-N` / `LN` form |

**Example:**

```bash
# By local ID
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets/clx123abc456"

# By Redmine ID
curl -H "X-API-Key: your-key" "https://your-server/api/external/tickets/1234"
```

## Write Endpoints

Both require an `X-API-Key` with `tickets:create` (create) or `tickets:update` (update) — session auth does not work here, unlike the read endpoints above.

### Create a Local Ticket

```
POST /api/external/tickets
```

Creates a local (not Redmine-synced) ticket. Body: `subject` (required), `description`, `tracker`, `priority`. A subject matching an unresolved email-parse placeholder (e.g. `(no subject)`) is rejected with `422` — fix the upstream extraction instead of submitting it. Returns `201` with `{ "ticket": {...} }` on success.

### Update a Ticket

```
PATCH /api/external/tickets/{id}
```

For a local ticket, updates fields directly (`subject`, `description`, `tracker`, `priority`, `projectName`, `status`/`statusId`). For a Redmine-synced ticket, proxies the update through the Redmine API instead (`status`/`statusId`, `notes`, `assignedToId`, `doneRatio`, `priorityId`) and re-syncs the issue afterward — closing or resolving a ticket this way also reassigns it away from its author. `status` accepts a status name (looked up against the status catalog); `statusId` accepts the numeric id directly.

## Response Format

### Success

```json
{
  "tickets": [
    {
      "id": "clx123abc456def789",
      "redmineIssueId": 1234,
      "subject": "Fix login bug with SSO",
      "description": "Users cannot login using SSO authentication...",
      "projectName": "Backend API",
      "tracker": "Bug",
      "status": "In Progress",
      "priority": "High",
      "assignedTo": "John Doe",
      "author": "Jane Smith",
      "dueDate": "2026-04-20T00:00:00.000Z",
      "doneRatio": 50,
      "createdAt": "2026-04-10T09:00:00.000Z",
      "updatedAt": "2026-04-14T12:00:00.000Z"
    }
  ],
  "total": 1,
  "limit": 20,
  "offset": 0
}
```

### Single Ticket

```json
{
  "id": "clx123abc456def789",
  "redmineIssueId": 1234,
  "subject": "Fix login bug with SSO",
  "description": "Users cannot login using SSO authentication...",
  "projectName": "Backend API",
  "tracker": "Bug",
  "status": "In Progress",
  "priority": "High",
  "assignedTo": "John Doe",
  "author": "Jane Smith",
  "dueDate": "2026-04-20T00:00:00.000Z",
  "doneRatio": 50,
  "createdAt": "2026-04-10T09:00:00.000Z",
  "updatedAt": "2026-04-14T12:00:00.000Z"
}
```

### Error

```json
{
  "error": "Ticket not found"
}
```

## n8n Integration Example

### 1. Create HTTP Request Node

In your n8n workflow, add an HTTP Request node:

- **Method:** GET
- **URL:** `{{$json.baseUrl}}/api/external/tickets`
- **Authentication:** Generic Credential Type → Header Auth, with name `X-API-Key` and your key as the value
- **Query Parameters:**
  - `search`: `{{$json.searchTerm}}` (if using dynamic search)

### 2. Example Workflow

```json
{
  "nodes": [
    {
      "name": "Manual Trigger",
      "type": "n8n-nodes-base_manualTrigger",
      "parameters": {},
      "id": "trigger"
    },
    {
      "name": "HTTP Request",
      "type": "n8n-nodes-base_httpRequest",
      "parameters": {
        "method": "GET",
        "url": "https://your-server/api/external/tickets",
        "authentication": "genericCredentialType",
        "genericAuthType": "httpHeaderAuth",
        "queryParameters": {
          "status": "In Progress"
        },
        "options": {
          "timeout": 5000
        }
      },
      "id": "http"
    }
  ],
  "connections": {
    "Manual Trigger": {
      "main": [[{"node": "http"}]]
    }
  }
}
```

### 3. Using Results

Access ticket data in subsequent nodes:

```javascript
// In n8n Expression
$json.tickets[0].subject        // Ticket subject
$json.tickets[0].status        // Ticket status
$json.tickets[0].assignedTo   // Assigned user
$json.total                  // Total matches
```

## Rate Limiting

There is no built-in rate limiting. If you need rate limiting:

1. Use n8n's built-in rate limiting
2. Add your own at proxy level (nginx, Cloudflare)
3. Contact about adding endpoint-specific limits

## Security Notes

1. **API Keys** - Keep them secure, don't expose in client-side code
2. **HTTPS** - Always use HTTPS in production
3. **IP Restrictions** - Consider adding IP allowlists in your firewall
4. **Write endpoints require the API key** - `POST /api/external/tickets` and `PATCH /api/external/tickets/{id}` don't fall back to session auth like the read endpoints do — anyone with the key can create or update tickets, so treat it accordingly
