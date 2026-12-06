require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const rateLimit = require('express-rate-limit');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.GEMINI_API_KEY) {
  console.error('Error: GEMINI_API_KEY is missing in .env');
  process.exit(1);
}

app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: { error: 'Too many requests. Please wait a minute.' }
});

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const CANDIDATE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash-lite'
];

let cachedModelName = null;

async function resolveModelName() {
  if (cachedModelName) return cachedModelName;

  try {
    const pager = await ai.models.list();
    const available = [];
    for await (const model of pager) {
      const name = (model.name || '').replace(/^models\//, '');
      const actions = model.supportedActions || model.supported_generation_methods || [];
      if (
        name &&
        name.includes('gemini') &&
        !name.includes('embedding') &&
        !name.includes('imagen') &&
        !name.includes('veo') &&
        (actions.length === 0 || actions.includes('generateContent'))
      ) {
        available.push(name);
      }
    }

    for (const candidate of CANDIDATE_MODELS) {
      if (available.includes(candidate)) {
        cachedModelName = candidate;
        console.log('Selected Gemini model:', cachedModelName);
        return cachedModelName;
      }
    }

    if (available.length > 0) {
      cachedModelName = available[0];
      console.log('Selected available Gemini model:', cachedModelName);
      return cachedModelName;
    }
  } catch (err) {
    console.warn('Could not list models dynamically, using fallback:', err.message);
  }

  cachedModelName = CANDIDATE_MODELS[0];
  return cachedModelName;
}

app.post('/api/chat', chatLimiter, async (req, res) => {
  try {
    const { message, history } = req.body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Message is required.' });
    }

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-10)
          .filter(
            (m) =>
              m &&
              typeof m.text === 'string' &&
              (m.role === 'user' || m.role === 'model')
          )
      : [];

    const contents = safeHistory.map((msg) => ({
      role: msg.role,
      parts: [{ text: msg.text.slice(0, 4000) }]
    }));

    contents.push({
      role: 'user',
      parts: [{ text: message.trim().slice(0, 4000) }]
    });

    const SYSTEM_INSTRUCTION = `
Tum UK Mini AI ho, ek helpful, clear aur friendly AI assistant.
Hamesha saaf, seedha aur madadgar jawab do.
Jab tak koi khaas na puche, kisi ka naam lekar khud ko introduce mat karo.
`.trim();

    let modelToUse = await resolveModelName();
    let response;

    try {
      response = await ai.models.generateContent({
        model: modelToUse,
        contents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          temperature: 0.7
        }
      });
    } catch (firstErr) {
      cachedModelName = null;
      let succeeded = false;
      for (const fallbackModel of CANDIDATE_MODELS) {
        try {
          response = await ai.models.generateContent({
            model: fallbackModel,
            contents,
            config: {
              systemInstruction,
              temperature: 0.7
            }
          });
          cachedModelName = fallbackModel;
          console.log('Switched to working model:', cachedModelName);
          succeeded = true;
          break;
        } catch (_) {
          // try next model
        }
      }
      if (!succeeded) throw firstErr;
    }

    res.json({ reply: response.text });
  } catch (error) {
    console.error('AI Error:', error.message || error);
    res.status(500).json({ error: 'Failed to get response from AI.' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});