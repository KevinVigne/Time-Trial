import pg from "pg";

export const pool = new pg.Pool({
  connectionString:
    process.env.DATABASE_URL ?? "postgres://timetrial:timetrial@localhost:5432/timetrial",
});
