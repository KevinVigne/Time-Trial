import { buildApp } from "./app.ts";
import { createPool, prepareDatabase } from "./db.ts";

const db = createPool(process.env.DATABASE_URL ?? "postgres://timetrial:timetrial@localhost:5432/timetrial");
await prepareDatabase(db);

const app = await buildApp({
  db,
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  logger: true,
});
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
