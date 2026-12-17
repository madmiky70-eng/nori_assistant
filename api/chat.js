
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Csak POST kérés engedélyezett."
    });
  }

  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "Az API-kulcs még nincs beállítva."
    });
  }

  try {
    const { message } = req.body || {};

    if (!message || typeof message !== "string") {
      return res.status(400).json({
        error: "Nem kaptam üzenetet."
      });
    }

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
          input: message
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

    return res.status(200).json({ reply });

  } catch (error) {
    return res.status(500).json({
      error: "Szerverhiba történt."
    });
  }
}
