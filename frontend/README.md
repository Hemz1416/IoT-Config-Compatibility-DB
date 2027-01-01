# IoT Device Configuration & Compatibility Portal (Next.js 15 + PostgreSQL 16 + pgvector)

This directory contains the full-stack Next.js 15 web application (`iot-config-compatibility-portal`) built for **Team 9's UE24CS351A DBMS Mini-Project**: **IoT Device Configuration & Compatibility Database (`iot_config_db`)**.

---

## 1. Architecture & Database Integration

- **Frontend Framework:** Next.js 15 (App Router, React 19, TypeScript)
- **Database Engine:** PostgreSQL 16.15 + `pgvector` v0.6.0 (`iot_config_db`)
- **Database Connection Layer (`src/lib/db.ts`):**
  - Connects via `node-postgres` (`pg.Pool`) using `process.env.DATABASE_URL` configured in `.env.local` (satisfying the Level 3 requirement that zero database credentials are hardcoded in source files).
  - Every page reads from and writes to PostgreSQL. If the database is unavailable, the app shows an error and saves nothing.

### API Routes (`src/app/api/*`)
1. **`GET / POST /api/devices` (`src/app/api/devices/route.ts`):**
   - `GET`: Queries `devices` and `components` with their `manufacturers` and `device_types`.
   - `POST`: Inserts a new IoT compute board into `devices` while enforcing database-level domain `CHECK` constraints (`chk_devices_operating_voltage: 0 < V <= 48.0`, `chk_devices_logic_level_voltage: 0 < V <= 12.0`).
   - `POST` with `{"action": "delete"}`: Runs `DELETE FROM devices WHERE device_id = $1`.
2. **`GET / POST /api/compatibility` (`src/app/api/compatibility/route.ts`):**
   - `GET`: Queries the 6-table analytical view `v_device_compatibility_overview`, the `GROUP BY / HAVING COUNT(dp.protocol_id) >= 4` protocol aggregation query, the compatibility status percentage breakdown, and the correlated subquery (`d.clock_speed_mhz >= AVG(d2.clock_speed_mhz)`).
   - `POST`: Checks the board and sensor voltages (`checkVoltage` in `src/lib/db.ts`) and inserts the result into `compatibility`.
3. **`GET / PATCH /api/notes` (`src/app/api/notes/route.ts`):**
   - `GET`: Turns the question into a 384-number keyword vector and ranks notes with `pgvector` cosine distance (`<=>`). The vectors come from hand-written word groups and letter triples (`computeEmbedding384`), not a trained AI model.
   - `PATCH`: Adds text to a note and updates its vector. The `BEFORE UPDATE` trigger `trg_config_notes_updated_at` sets `updated_at`, and the route returns the times before and after.

---

## 2. Demo Role Switch

The top bar switches between two demo roles. It only turns buttons on and off: **there is no login, and the API does not check roles**, so do not put this app on a public server.
- **`Hardware Admin` (Lab Instructor / Systems Architect):** Full read/write privileges—can register new prototype IoT boards, record compatibility bench evaluations, delete prototype boards, and append verification notes to trigger `trg_config_notes_updated_at`.
- **`Embedded Engineer` (Student / Developer):** Read-only privileges—can inspect the compatibility matrix, run voltage safety evaluations, execute `pgvector` semantic searches, and inspect `GROUP BY / HAVING` and correlated subquery analytics. Buttons that change data are disabled.

---

## 3. Running Locally

Needs Node.js 22.18 or newer. Create the database first (see the main README), then copy `.env.example` to `.env.local` and fill it in.

```bash
cd frontend
npm install
npm run embed   # gives the seeded notes searchable vectors
npm run dev
```

Then open `http://localhost:3000` in your browser.

## 4. Tests

With the app running, `npm test` checks that the API really saves to the database and that search finds the right note. GitHub Actions runs the same tests on PostgreSQL 16.
