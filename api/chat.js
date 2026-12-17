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

// ÉKEZETEK NÉLKÜLI SZÖVEG
function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// ANNAK FELISMERÉSE, HA A FELHASZNÁLÓ
// AZ ÖSSZES RÓLA ELMENTETT EMLÉKET KÉRI
function asksForAllMemories(message) {
  const text = normalizeText(message);

  const patterns = [
    /mit tudsz rolam/,
    /milyen emlekeket orzol rolam/,
    /milyen emlekeket tartasz eszben rolam/,
    /sorold fel az emlekeimet/,
    /sorold fel.*emlek/,
    /miket tudsz rolam/,
    /mit jegyeztel meg rolam/,
    /mire emlekszel velem kapcsolatban/,
    /milyen informaciokat orzol rolam/
  ];

  return patterns.some(pattern => pattern.test(text));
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

    // TELJES EMLÉKLISTA KÉRÉSÉNEK FELISMERÉSE
    const wantsAllMemories = asksForAllMemories(message);

    let memories;

    if (wantsAllMemories) {
      // ILYENKOR AZ ÖSSZES EMLÉKET LEKÉRJÜK
      memories = await sql`
        SELECT category, content, importance
        FROM nori_memories
        ORDER BY importance DESC, updated_at DESC
      `;
    } else {
      // EGYÉBKÉNT MARAD A KAPCSOLÓDÓ EMLÉKEK KERESÉSE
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

      memories = relevantMemories.length > 0
        ? relevantMemories
        : await sql`
            SELECT category, content, importance
            FROM nori_memories
            ORDER BY importance DESC, updated_at DESC
            LIMIT 10
          `;
    }

    const memoryText = memories.length
      ? memories.map((item, index) =>
          `${index + 1}. [${item.category}] ${item.content}`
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
Az alábbi információk a tartós memóriádban elmentett
korábbi emlékek.

Vedd figyelembe őket, ha kapcsolódnak a kérdéshez.
Ne erőltesd bele a válaszba az oda nem illő emlékeket.
Ne állítsd, hogy emlékszel valamire, ha az nincs itt
vagy a beszélgetési előzményekben.

ELÉRHETŐ EMLÉKEK:
${memoryText}

MEMÓRIAFELSOROLÁSI SZABÁLY:
${wantsAllMemories
  ? `A felhasználó most kifejezetten az összes róla
elmentett emléket kérdezi.
Sorold fel az ELÉRHETŐ EMLÉKEK részben szereplő
összes emléket, hiánytalanul, egyetlen válaszban.
Ne hagyj ki egyetlen elemet sem.
Ne válogass közülük fontosság vagy téma alapján.
Ne egészítsd ki a listát korábbi beszélgetésből
származó vagy kitalált információval.
Ha nincs egyetlen elmentett emlék sem, mondd ezt el.`
  : `A felhasználó nem kérte az összes emlék felsorolását.
Csak az aktuális kérdéshez kapcsolódó emlékeket használd.
Ne sorold fel automatikusan az összes emléket.`}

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

    // EMLÉKEK FELISMERÉSE ÉS FRISSÍTÉSE
    try {
      // A MEGLÉVŐ EMLÉKEK TELJES LISTÁJÁNAK LEKÉRÉSE
      const existingMemories = await sql`
        SELECT category, content, importance
        FROM nori_memories
        ORDER BY updated_at DESC
        LIMIT 100
      `;

      const existingMemoryText = existingMemories.length
        ? existingMemories.map(item =>
            `- [${item.category}] ${item.content}`
          ).join("\n")
        : "Még nincs elmentett emlék.";

      const memoryResult = await callOpenAI(apiKey, {
        model: MODEL,
        instructions: `
Te Nóri tartós memóriafelismerő és memóriafrissítő rendszere vagy.

A FELADATOD:
A felhasználó mostani üzenetéből állapítsd meg,
hogy van-e új, tartósan hasznos információ,
vagy egy korábban elmentett emlék megváltozott.

A FELHASZNÁLÓ MOSTANI ÜZENETE AZ ELSŐDLEGES BIZONYÍTÉK.
Az asszisztens válasza nem bizonyíték.

MEGLÉVŐ EMLÉKEK:
${existingMemoryText}

ÚJ EMLÉK MENTÉSE:
- Csak egyértelmű, tartós személyes információt ments.
- Menthetők a kedvencek, tartós preferenciák,
  hosszabb távú érdeklődési körök és saját projektek.
- Csak a felhasználó saját magáról szóló kijelentéseit mentsd.
- Ne következtess és ne találgass.

RÉGI EMLÉK FRISSÍTÉSE:
- Ha a felhasználó egyértelműen közli, hogy egy korábbi
  preferenciája vagy ténye megváltozott, frissítsd a régit.
- A régi emlék pontos szövegét használd az old_content mezőben.
- Csak akkor frissíts, ha a régi emlék valóban ugyanarról
  a tulajdonságról vagy preferenciáról szól.
- Ne frissíts más, csak hasonló témájú emléket.
- Ne hozz létre új emléket, ha ugyanazt az információt
  egy meglévő emlék frissítésével lehet kezelni.
- Ha nem egyértelmű, hogy a felhasználó változtatni akar,
  ne frissíts semmit.
- A régi emlékeket ne töröld.

PÉLDÁK:
- Régi: „A felhasználó kedvenc étele a töltött káposzta.”
  Új üzenet: „Már a húsleves a kedvenc ételem.”
  -> A régi emlék frissítése húslevesre.

- Régi: „A felhasználó kedvenc színe a kék.”
  Új üzenet: „Már nem a kék a kedvenc színem, hanem a zöld.”
  -> A régi emlék frissítése zöldre.

- Régi: „A felhasználó kedvenc színe a kék.”
  Új üzenet: „Szeretem a zöld színt is.”
  -> Nem frissítés. Ez nem jelenti azt,
     hogy megváltozott a kedvenc színe.

- „Lehet, hogy jövőre elköltözöm.”
  -> Nem menthető.

- „Ma fáradt vagyok.”
  -> Nem menthető.

TILTOTT ADATOK:
- Ne ments jelszót, API-kulcsot, hozzáférési adatot,
  banki adatot vagy személyazonosító adatot.
- Ne ments egészségügyi, vallási, politikai,
  szexuális vagy más különösen érzékeny adatot.
- Ne ments más személyek bizalmas adatait.
- Ne ments kérdést, feltételezést, viccet,
  szerepjátékot vagy példaként említett adatot.

KIMENET:
Kizárólag érvényes JSON-t adj vissza,
más szöveg és Markdown nélkül, pontosan ebben a formában:

{
  "memories": [
    {
      "category": "preferences",
      "content": "A felhasználó kedvenc étele a húsleves.",
      "importance": 3
    }
  ],
  "updates": [
    {
      "old_content": "A felhasználó kedvenc étele a töltött káposzta.",
      "category": "preferences",
      "content": "A felhasználó kedvenc étele a húsleves.",
      "importance": 3
    }
  ]
}

Ha nincs új emlék vagy frissítés, az adott lista legyen üres.

Legfeljebb 5 új emléket és 5 frissítést adj vissza.
Az importance értéke 1 és 5 közötti egész szám legyen.
Az old_content mezőnek pontosan egyeznie kell
egy meglévő emlék teljes szövegével.
`,
        input: JSON.stringify({
          user_message: message,
          existing_memories: existingMemories
        })
      });

      const cleaned = memoryResult
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/, "")
        .trim();

      const parsed = JSON.parse(cleaned);

      const updates = Array.isArray(parsed.updates)
        ? parsed.updates.slice(0, 5)
        : [];

      const newMemories = Array.isArray(parsed.memories)
        ? parsed.memories.slice(0, 5)
        : [];

      // MEGLÉVŐ EMLÉKEK FRISSÍTÉSE
      for (const update of updates) {
        if (
          !update ||
          typeof update.old_content !== "string" ||
          typeof update.content !== "string" ||
          !update.old_content.trim() ||
          !update.content.trim()
        ) {
          continue;
        }

        const oldContent = update.old_content.trim();
        const content = update.content.trim().slice(0, 1000);

        const category =
          typeof update.category === "string"
            ? update.category.slice(0, 50)
            : "general";

        const importance = Math.max(
          1,
          Math.min(5, Number(update.importance) || 3)
        );

        // CSAK PONTOSAN EGYEZŐ RÉGI EMLÉKET FRISSÍTÜNK
        await sql`
          UPDATE nori_memories
          SET
            category = ${category},
            content = ${content},
            importance = ${importance},
            updated_at = NOW()
          WHERE LOWER(content) = LOWER(${oldContent})
        `;
      }

      // ÚJ EMLÉKEK MENTÉSE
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
      console.error(
        "Memóriafelismerési vagy frissítési hiba:",
        memoryError
      );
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
