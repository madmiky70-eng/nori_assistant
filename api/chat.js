import { neon } from "@neondatabase/serverless";
import { randomUUID } from "node:crypto";
import { isAuthenticated } from "./auth.js";

const MODEL = "gpt-6-luna";

async function callOpenAI(apiKey, body) {
  const response = await fetch(
    "https://api.openai.com/v1/responses",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(
      data.error?.message || "OpenAI API hiba."
    );
  }

  return data.output_text ||
    (data.output || [])
      .flatMap(item => item.content || [])
      .filter(item => item.type === "output_text")
      .map(item => item.text)
      .join("\n");
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (!isAuthenticated(req)) {
    return res.status(401).json({
      error: "A hozzáféréshez be kell jelentkezni."
    });
  }

  const databaseUrl = process.env.DATABASE_URL;

  if (req.method === "GET") {
    try {
      const conversationId = req.query.conversationId;

      if (
        typeof conversationId !== "string" ||
        !conversationId ||
        conversationId.length > 100
      ) {
        return res.status(400).json({
          error: "Érvénytelen beszélgetésazonosító."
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

    const relevantMemories = await sql`
      WITH search_terms AS (
        SELECT DISTINCT LOWER(term) AS term
        FROM unnest(
          regexp_split_to_array(
            ${message},
            '[^[:alnum:]]+'
          )
        ) AS term
        WHERE char_length(term) >= 3
      )
      SELECT category, content, importance
      FROM nori_memories
      WHERE EXISTS (
        SELECT 1
        FROM search_terms
        WHERE
          LOWER(nori_memories.content)
            LIKE '%' || search_terms.term || '%'
          OR
          LOWER(nori_memories.category)
            LIKE '%' || search_terms.term || '%'
      )
      ORDER BY importance DESC, updated_at DESC
      LIMIT 20
    `;

    const memories = relevantMemories.length > 0
      ? relevantMemories
      : await sql`
          SELECT category, content, importance
          FROM nori_memories
          ORDER BY importance DESC, updated_at DESC
          LIMIT 10
        `;

    const memoryText = memories.length
      ? memories.map(item =>
          `- [${item.category}] ${item.content}`
        ).join("\n")
      : "Jelenleg még nincsenek elmentett emlékek.";

    const instructions = `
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
- Figyelembe veszed a korábbi üzeneteket.
- Nem teszel fel minden válasz végén újabb kérdést.
- Magyarul válaszolsz, hacsak más nyelvet nem kérnek.

HOSSZÚ TÁVÚ MEMÓRIA:
Az alábbi információk a beszélgetéshez kiválasztott
korábbi emlékek.

Vedd figyelembe őket, ha kapcsolódnak a kérdéshez.
Ne erőltesd bele a válaszba az oda nem illő emlékeket.
Ne állítsd, hogy emlékszel valamire, ha az nincs itt
vagy a beszélgetési előzményekben.

ELÉRHETŐ EMLÉKEK:
${memoryText}

FONTOS:
- Ne találj ki személyes információkat.
- Ha valamit nem tudsz, őszintén mondd el.
- A kényes személyes adatokat kezeld különös óvatossággal.
`;

    const reply = await callOpenAI(apiKey, {
      model: MODEL,
      instructions,
      input: history
    });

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

    // BIZTOS, HOSSZÚ TÁVON HASZNOS EMLÉKEK FELISMERÉSE
    try {
      const memoryResult = await callOpenAI(apiKey, {
        model: MODEL,
        instructions: `
Te Nóri tartós memóriafelismerő rendszere vagy.

A FELADATOD:
A felhasználó mostani üzenetéből válaszd ki azokat
az információkat, amelyek biztosan igazak, egyértelműen
a felhasználóról szólnak, és későbbi beszélgetésekben
is hasznosak lehetnek.

MIT MENTHETSZ EL:
- A felhasználó egyértelműen közölt kedvenceit
  és tartós személyes preferenciáit.
- Hosszabb távú érdeklődési köreit.
- Hosszabb távú céljait és saját projektjeit.
- Olyan stabil körülményeket, amelyek később
  segíthetnek személyre szabni a válaszokat.

SZIGORÚ SZABÁLYOK:
1. Elsősorban és kizárólag a user_message tartalmából
   dolgozz. Az assistant_reply nem bizonyíték.
2. Csak akkor ments, ha a felhasználó saját magáról
   egyértelműen állít valamit.
3. Ne következtess és ne találgass.
4. Ne ments kérdést, feltételezést, hipotézist,
   viccet, szerepjátékot vagy példaként említett adatot.
5. Ne ments egyszeri eseményt, pillanatnyi hangulatot,
   átmeneti tervet vagy jelentéktelen részletet.
6. Ha nem egyértelmű, hogy az információ tartós,
   inkább ne mentsd el.
7. Ne ments jelszót, API-kulcsot, hozzáférési adatot,
   banki adatot vagy személyazonosító adatot.
8. Ne ments egészségügyi, vallási, politikai,
   szexuális vagy más különösen érzékeny adatot.
9. Ne ments más személyek bizalmas adatait.
10. Ne fogalmazz át bizonytalan információt biztos tényként.
11. Ha nincs megfelelő emlék, a memories lista legyen üres.

PÉLDÁK:
- „A kedvenc színem a kék.” -> menthető.
- „Szeretem az őszt.” -> menthető, ha egyértelmű
  személyes preferenciaként hangzik el.
- „Lehet, hogy jövőre költözöm.” -> nem menthető.
- „Mi lenne, ha kutyát vennék?” -> nem menthető.
- „Ma fáradt vagyok.” -> nem menthető.

Kizárólag érvényes JSON-t adj vissza,
más szöveg és Markdown nélkül, ebben a formában:

{
  "memories": [
    {
      "category": "preferences",
      "content": "A felhasználó kedvenc színe a kék.",
      "importance": 3
    }
  ]
}

Legfeljebb 5 emléket adj vissza.
Az importance értéke 1 és 5 közötti egész szám legyen.
A category rövid kategórianév legyen.
`,
        input: JSON.stringify({
          user_message: message,
          assistant_reply: reply
        })
      });

      const cleaned = memoryResult
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

      const parsed = JSON.parse(cleaned);

      const newMemories = Array.isArray(parsed.memories)
        ? parsed.memories.slice(0, 5)
        : [];

      for (const memory of newMemories) {
        if (
          !memory ||
          typeof memory.content !== "string" ||
          !memory.content.trim()
        ) {
          continue;
        }

        const category =
          typeof memory.category === "string"
            ? memory.category.slice(0, 50)
            : "general";

        const content = memory.content.trim().slice(0, 1000);

        const importance = Math.max(
          1,
          Math.min(5, Number(memory.importance) || 3)
        );

        await sql`
          INSERT INTO nori_memories
            (category, content, importance)
          SELECT
            ${category},
            ${content},
            ${importance}
          WHERE NOT EXISTS (
            SELECT 1
            FROM nori_memories
            WHERE LOWER(content) = LOWER(${content})
          )
        `;
      }

    } catch (memoryError) {
      console.error("Memóriamentési hiba:", memoryError);
    }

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
