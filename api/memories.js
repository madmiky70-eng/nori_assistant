import { neon } from "@neondatabase/serverless";
import { isAuthenticated } from "./auth.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  // BEJELENTKEZÉS ELLENŐRZÉSE
  if (!isAuthenticated(req)) {
    return res.status(401).json({
      error: "A memóriafunkció használatához be kell jelentkezni."
    });
  }

  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    return res.status(500).json({
      error: "Az adatbázis-kapcsolat nincs beállítva."
    });
  }

  const sql = neon(databaseUrl);

  try {
    // MEMÓRIÁK LISTÁZÁSA
    if (req.method === "GET") {
      const memories = await sql`
        SELECT id, category, content, importance,
               created_at, updated_at
        FROM nori_memories
        ORDER BY importance DESC, updated_at DESC
      `;

      return res.status(200).json({ memories });
    }

    // MEMÓRIA MÓDOSÍTÁSA
    if (req.method === "PUT") {
      const { id, category, content, importance } = req.body || {};

      if (
        !id ||
        typeof content !== "string" ||
        !content.trim()
      ) {
        return res.status(400).json({
          error: "Hiányzó memóriaazonosító vagy tartalom."
        });
      }

      const result = await sql`
        UPDATE nori_memories
        SET
          category = ${String(category || "general").slice(0, 50)},
          content = ${content.trim().slice(0, 1000)},
          importance = ${Math.max(
            1,
            Math.min(5, Math.floor(Number(importance) || 3))
          )},
          updated_at = NOW()
        WHERE id = ${id}
        RETURNING id, category, content, importance,
                  created_at, updated_at
      `;

      if (!result.length) {
        return res.status(404).json({
          error: "A memória nem található."
        });
      }

      return res.status(200).json({
        success: true,
        memory: result[0]
      });
    }

    // MEMÓRIA TÖRLÉSE
    if (req.method === "DELETE") {
      const { id } = req.body || {};

      if (!id) {
        return res.status(400).json({
          error: "Hiányzik a memóriaazonosító."
        });
      }

      const result = await sql`
        DELETE FROM nori_memories
        WHERE id = ${id}
        RETURNING id
      `;

      if (!result.length) {
        return res.status(404).json({
          error: "A memória nem található."
        });
      }

      return res.status(200).json({
        success: true,
        deletedId: result[0].id
      });
    }

    return res.status(405).json({
      error: "Nem támogatott kérés."
    });

  } catch (error) {
    console.error("Memóriakezelési hiba:", error);

    return res.status(500).json({
      error: "Nem sikerült végrehajtani a memóriaműveletet."
    });
  }
}
