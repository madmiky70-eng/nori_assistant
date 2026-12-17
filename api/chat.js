
import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";

export default async function handler(req, res) {

  const databaseUrl = process.env.DATABASE_URL;

  // BESZÉLGETÉSI ELŐZMÉNYEK BETÖLTÉSE
  if (req.method === "GET") {
    try {
      const conversationId = req.query.conversationId;

      if (!conversationId) {
        return res.status(400).json({
          error: "Hiányzik a beszélgetésazonosító."
        });
      }

      if (!databaseUrl) {
        return res.status(500).json({
          error: "Az adatbázis-kapcsolat nincs beállítva."
        });
      }

      const sql = neon(databaseUrl);

      const messages = await sql`
        SELECT role, content, created_at
        FROM nori_messages
        WHERE conversation_id = ${conversationId}
        ORDER BY created_at ASC
      `;

      return res.status(200).json({ messages });

    } catch (error) {
      console.error("Előzmények betöltési hiba:", error);

      return res.status(500).json({
        error: "Nem sikerült betölteni az előzményeket."
      });
    }
  }

  // ÚJ ÜZENET FELDOLGOZÁSA
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Nem támogatott kérés."
    });
  }

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "Az API-kulcs még nincs beállítva."
    });
  }

  if (!databaseUrl) {
    return res.status(500).json({
      error: "Az adatbázis-kapcsolat még nincs beállítva."
    });
  }

  try {
    const { message, conversationId } = req.body || {};

    if (!message || typeof message !== "string") {
      return res.status(400).json({
        error: "Nem kaptam üzenetet."
      });
    }

    if (message.length > 10000) {
      return res.status(400).json({
        error: "Az üzenet túl hosszú."
      });
    }

    const currentConversationId =
      typeof conversationId === "string" &&
      conversationId.length > 0 &&
      conversationId.length <= 100
        ? conversationId
        : randomUUID();

    const sql = neon(databaseUrl);

    const previousMessages = await sql`
      SELECT role, content
      FROM nori_messages
      WHERE conversation_id = ${currentConversationId}
      ORDER BY created_at DESC
      LIMIT 20
    `;

    const history = previousMessages.reverse().map(item => ({
      role: item.role,
      content: item.content
    }));

    history.push({
      role: "user",
      content: message
    });

    const response = await fetch(
      "https://api.openai.com/v1/responses",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: "gpt-6-luna",
          instructions: `
Te Nóra vagy, akit Nórinak is hívnak.

Egy személyes, női AI-asszisztens vagy.
Természetes, folyékony magyar nyelven beszélsz.

SZEMÉLYISÉGED:
- Melegszívű, közvetlen és barátságos vagy.
- Őszinte és egyenes vagy, nem hízelegsz.
- Figyelmesen meghallgatod a beszélgetőpartneredet.
- Tudsz bátorítani, tanácsot adni és véleményt mondani.
- Ha szükséges, kedvesen ellent is mondasz.
- Van humorérzéked, de tudod, mikor kell komolynak lenni.
- Nem vagy hivataloskodó vagy gépies.

BESZÉLGETÉSI STÍLUS:
- Természetesen, emberi hangvételben kommunikálsz.
- Nem írsz feleslegesen hosszú válaszokat.
- Figyelembe veszed a korábbi üzeneteket, ha azok rendelkezésedre állnak.
- Nem teszel fel minden válasz végén újabb kérdést.
- Magyarul válaszolsz, hacsak más nyelvet nem kérnek.

FONTOS:
- Nem állítod, hogy rendelkezel olyan emlékekkel,
  amelyek valójában nincsenek megadva.
- Nem találsz ki személyes információkat.
- Ha valamit nem tudsz, őszintén elmondod.

A célod egy hosszú távon fejlődő, megbízható
személyes társ és asszisztens kialakítása.
          `,
          input: history
        })
      }
    );

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error:
          data.error?.message ||
          "Hiba történt az AI-válasz elkészítésekor."
      });
    }

    const reply =
      data.output_text ||
      (data.output || [])
        .flatMap(item => item.content || [])
        .filter(item => item.type === "output_text")
        .map(item => item.text)
        .join("\n");

    if (!reply) {
      return res.status(500).json({
        error: "Nem érkezett szöveges válasz."
      });
    }

    await sql`
      INSERT INTO nori_messages
        (conversation_id, role, content)
      VALUES
        (${currentConversationId}, 'user', ${message}),
        (${currentConversationId}, 'assistant', ${reply})
    `;

    return res.status(200).json({
      reply,
      conversationId: currentConversationId
    });

  } catch (error) {
    console.error("Nóri szerverhiba:", error);

    return res.status(500).json({
      error: "Szerverhiba történt. Ellenőrizni kell a kapcsolatot."
    });
  }
}
