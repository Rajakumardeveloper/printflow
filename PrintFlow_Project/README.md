# PrintFlow

Persistent local print-shop manager. Run `npm.cmd start`, then open `http://localhost:3000`.

Customer portal: `/`  
Admin dashboard: `/admin` (default credentials: `admin` / `change-me-now` — set `ADMIN_USER` and `ADMIN_PASSWORD` before production use).

Jobs are stored in `data/jobs.json`; originals are saved in `uploads/`. Back up both folders together. The database is written atomically to protect completed records during a restart.
