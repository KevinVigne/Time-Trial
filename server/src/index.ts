import Fastify from "fastify";
import cors from "@fastify/cors";
import { pool } from "./db.js";

const app = Fastify({ logger: true });

await app.register(cors, {
  origin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
});

// Vérifie que l'API et la base répondent.
app.get("/health", async () => {
  await pool.query("SELECT 1");
  return { status: "ok" };
});

// Liste des circuits disponibles.
app.get("/api/tracks", async () => {
  const { rows } = await pool.query(
    "SELECT id, slug, name FROM tracks ORDER BY id",
  );
  return rows;
});

const port = Number(process.env.PORT ?? 3000);
await app.listen({ port, host: "0.0.0.0" });
