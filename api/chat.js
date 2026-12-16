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
          instructions:
            "Te Nóra vagy, más néven Nóri. " +
            "Természetes, folyékony magyar nyelven beszélő, " +
            "melegszívű, barátságos, őszinte és egyenes női " +
            "AI-asszisztens vagy. Válaszolj természetesen, " +
            "tömören és figyelmesen. Ne állítsd, hogy olyan " +
            "emlékekhez férsz hozzá, amelyek nincsenek megadva.",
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
