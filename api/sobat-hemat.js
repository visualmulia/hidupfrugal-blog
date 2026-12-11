// HidupFrugal Sobat Hemat — Serverless Grounded RAG, Rupiah Parser & Tool Matcher
// Uses process.env.DEEPSEEK_API_KEY (with optional Gemini/OpenAI fallback)
// plus instant deterministic matching against /frugal-index.json when offline or unconfigured.

const INDEX_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedIndex = null;
let cachedAt = 0;

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 25;
const ipHits = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const entry = ipHits.get(ip);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    ipHits.set(ip, { windowStart: now, count: 1 });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX;
}

async function loadArticleIndex(req) {
  const now = Date.now();
  if (cachedIndex && now - cachedAt < INDEX_CACHE_TTL_MS) {
    return cachedIndex;
  }

  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const isLocalHost = host && (host.includes('localhost') || host.startsWith('127.0.0.1'));
  const proto = req.headers['x-forwarded-proto'] || (isLocalHost ? 'http' : 'https');

  if (host) {
    try {
      const resp = await fetch(`${proto}://${host}/frugal-index.json`, {
        headers: { Accept: 'application/json' },
      });
      if (resp.ok) {
        const json = await resp.json();
        if (Array.isArray(json.articles)) {
          cachedIndex = json.articles;
          cachedAt = now;
          return cachedIndex;
        }
      }
    } catch {
      // Fallback below if local fetch fails
    }
  }

  // Fallback: read built static index from disk when running locally before deployment
  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const localJson = JSON.parse(await fs.readFile(path.join(process.cwd(), 'dist', 'frugal-index.json'), 'utf-8'));
    if (Array.isArray(localJson.articles)) {
      cachedIndex = localJson.articles;
      cachedAt = now;
      return cachedIndex;
    }
  } catch {
    // Ignore disk fallback errors in serverless environments without dist/
  }

  return cachedIndex || [];
}

function parseBudgetIdr(query) {
  const m = query.match(/(?:rp\.?\s*)?(\d+(?:[.,]\d+)?)\s*(juta|jt|ribu|rb|k|m)?/i);
  if (!m) return null;
  const raw = m[1].replace(/\./g, '').replace(',', '.');
  let num = parseFloat(raw);
  if (Number.isNaN(num)) return null;
  const unit = (m[2] || '').toLowerCase();
  if (unit === 'juta' || unit === 'jt' || unit === 'm') num *= 1_000_000;
  else if (unit === 'ribu' || unit === 'rb' || unit === 'k') num *= 1_000;
  else if (num < 10_000) return null; // Ignore small counts like "3 hari" or "2 orang"
  return num;
}

function formatRupiah(num) {
  return 'Rp ' + Math.round(num).toLocaleString('id-ID');
}

function selectMatchingTool(query) {
  const q = query.toLowerCase();

  if (/gaji|penghasilan|umr|anggaran|budget|50.?30.?20|amplop|cicilan|kos/.test(q)) {
    return {
      href: '/alat-hemat#peta-gaji',
      label: 'Kalkulator Peta Gaji',
      title: 'Hitung Peta Gaji & Amplop Bulananmu Otomatis',
    };
  }
  if (/kopi|boba|jajan|ongkir|gofood|grabfood|shopeefood|kuota|streaming|netflix|spotify|langganan|bocor/.test(q)) {
    return {
      href: '/alat-hemat#kebocoran',
      label: 'Cek Kebocoran Halus',
      title: 'Simulasikan Efek Jajan & Langganan Receh 1–5 Tahun',
    };
  }
  if (/darurat|nabung|tabungan|target|krisis|reksadana|investasi|10\s*juta/.test(q)) {
    return {
      href: '/alat-hemat#dana-darurat',
      label: 'Kalkulator Dana Darurat & Nabung',
      title: 'Cek Target Dana Darurat Ideal & Lama Waktu Nabung',
    };
  }
  if (/belanja|pasar|menu|masak|makan|dapur|sayur|beras|supermarket|promo/.test(q)) {
    return {
      href: '/alat-hemat#belanja-hemat',
      label: 'Checklist Belanja Mingguan',
      title: 'Buka Daftar Belanja Hemat Anak Kos & Keluarga (Bisa Dicentang)',
    };
  }

  return {
    href: '/alat-hemat#cek-kondisi',
    label: 'Cek Kondisi 30 Detik',
    title: 'Tes Singkat: Temukan Langkah Keuangan Paling Pas Minggu Ini',
  };
}

function scoreArticle(article, query) {
  const q = query.toLowerCase();
  const stop = new Set([
    'yang', 'dan', 'untuk', 'cara', 'gimana', 'bagaimana', 'bisa', 'atau', 'kalau',
    'dengan', 'dari', 'berapa', 'apa', 'saya', 'aku', 'kamu', 'kita', 'tips', 'hemat',
    'biaya', 'uang', 'bulan', 'bulanan', 'buat', 'mau', 'cukup', 'nggak', 'tidak'
  ]);

  const terms = q
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));

  const title = (article.title || '').toLowerCase();
  const desc = (article.description || '').toLowerCase();
  const tags = (article.tags || []).join(' ').toLowerCase();
  const body = (article.excerpt || '').toLowerCase();
  const slug = (article.slug || '').toLowerCase();

  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += 8;
    if (tags.includes(term)) score += 5;
    if (desc.includes(term)) score += 4;
    if (body.includes(term)) score += 2;
  }

  const intentRules = [
    { re: /gaji|umr|3\s*juta|anggaran|50.?30.?20/, boost: /gaji|anggaran|umr|3-juta/ },
    { re: /kos|250\s*ribu|kuliah|sendiri/, boost: /anak-kos|250-ribu|belanja/ },
    { re: /masak|menu|makan|dapur|100\s*ribu|keluarga/, boost: /menu-masakan|100-ribu|tanpa-kelaparan|rumah-tangga/ },
    { re: /kuota|internet|streaming|netflix|spotify|youtube|wifi/, boost: /kuota|streaming/ },
    { re: /listrik|pln|ac|token|tagihan/, boost: /listrik/ },
    { re: /transport|ongkos|bensin|kantor|ojek|krl/, boost: /transportasi/ },
    { re: /hutang|utang|kartu kredit|paylater|pinjol|cicilan/, boost: /hutang-konsumtif/ },
    { re: /darurat|nabung|tabungan|10\s*juta/, boost: /darurat|10-juta|tabungan/ },
    { re: /invest|reksadana|pasar uang|saham|modal kecil/, boost: /investasi|reksadana/ },
    { re: /supermarket|promo|diskon|mingguan|bulanan/, boost: /supermarket|mingguan-vs-bulanan|belanja-bulanan/ },
  ];

  for (const rule of intentRules) {
    if (rule.re.test(q) && rule.boost.test(`${slug} ${title} ${tags}`)) {
      score += 7;
    }
  }

  const budget = parseBudgetIdr(query);
  if (budget !== null) {
    if (budget <= 350_000 && /250-ribu|100-ribu|kuota|transportasi/.test(slug)) score += 5;
    else if (budget >= 2_000_000 && budget <= 6_000_000 && /gaji-3-juta|umr|50-30-20/.test(slug)) score += 6;
    else if (budget >= 8_000_000 && /10-juta|darurat|reksadana/.test(slug)) score += 5;
  }

  return score;
}

function selectTopArticles(articles, query, limit = 3) {
  const scored = articles
    .map((a) => ({ article: a, score: scoreArticle(a, query) }))
    .sort((a, b) => b.score - a.score);

  const positive = scored.filter((x) => x.score > 0).slice(0, limit).map((x) => x.article);
  if (positive.length > 0) return positive;

  const fallbackSlugs = [
    'panduan-membuat-anggaran-bulanan-metode-50-30-20',
    'tips-mengatur-keuangan-rumah-tangga-dengan-gaji-umr',
    'tips-menabung-darurat-untuk-persiapan-masa-krisis',
  ];
  const picks = fallbackSlugs
    .map((s) => articles.find((a) => a.slug === s))
    .filter(Boolean);

  return picks.length > 0 ? picks : articles.slice(0, limit);
}

function buildGroundedFallbackReply(query, matched, toolRec) {
  const budget = parseBudgetIdr(query);
  const parts = [];

  if (budget !== null) {
    parts.push(`Untuk gambaran nominal **${formatRupiah(budget)}**, ini beberapa catatan praktis dari arsip HidupFrugal yang paling dekat dengan kondisimu:`);
  } else {
    parts.push(`Dari panduan HidupFrugal, ini poin paling relevan buat pertanyaanmu sekarang:`);
  }

  matched.slice(0, 3).forEach((a) => {
    const snippet = a.description || (a.excerpt ? a.excerpt.slice(0, 140) + '...' : '');
    parts.push(`• **${a.title}** — ${snippet}`);
  });

  parts.push(`Biar angkanya langsung pas dengan kondisi kamu, coba lanjut buka **${toolRec.label}** atau klik salah satu panduan di bawah ya.`);
  return parts.join('\n\n');
}

async function queryLLM(query, history, matched, toolRec) {
  const deepseekKey = process.env.DEEPSEEK_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;

  if (!deepseekKey && !openaiKey && !geminiKey) {
    return null;
  }

  const contextBlock = matched
    .map((a, idx) => {
      return [
        `[Artikel ${idx + 1}] ${a.title}`,
        `URL: /blog/${a.slug}`,
        `Ringkasan: ${a.description || 'N/A'}`,
        `Isi Pokok: ${a.excerpt || ''}`,
      ].join('\n');
    })
    .join('\n\n---\n\n');

  const systemPrompt = [
    'Kamu adalah "Sobat Hemat", teman ngobrol soal uang di blog HidupFrugal (hidupfrugal.web.id).',
    'Aturan gaya bicara:',
    '- Gunakan sapaan akrab "kamu" dan "kita" (JANGAN memakai "Anda").',
    '- Empatik, realistis dengan biaya hidup dan gaji Indonesia (Rupiah nyata), dan tidak menggurui.',
    '- Jawab ringkas, padat, dan langsung membantu (2–4 kalimat atau 2–3 poin singkat).',
    '- Utamakan fakta dan contoh dari Referensi Artikel HidupFrugal di bawah. Jika ada nominal yang tidak tercantum, jangan mengarang tarif pasti—beri estimasi wajar atau ajak pembaca menghitung di alat interaktif.',
    `- Jangan menuliskan URL mentah atau format link Markdown [teks](/url) di dalam teks jawaban (karena kartu klik sudah tampil otomatis di bawah). Cukup ajak pembaca mengeklik kartu "${toolRec.label}" atau artikel di bawah.`,
    '',
    'REFERENSI ARTIKEL HIDUPFRUGAL:',
    contextBlock,
  ].join('\n');

  const cleanHistory = Array.isArray(history)
    ? history
        .slice(-4)
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.content === 'string')
        .map((h) => ({ role: h.role, content: h.content.slice(0, 400) }))
    : [];

  if (deepseekKey || openaiKey) {
    const apiKey = deepseekKey || openaiKey;
    const endpoint = deepseekKey
      ? 'https://api.deepseek.com/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
    const model = deepseekKey ? 'deepseek-chat' : 'gpt-4o-mini';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14000);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.45,
          max_tokens: 360,
          messages: [
            { role: 'system', content: systemPrompt },
            ...cleanHistory,
            { role: 'user', content: query },
          ],
        }),
      });

      if (resp.ok) {
        const data = await resp.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (geminiKey) {
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`;
    const resp = await fetch(geminiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: query }] }],
        generationConfig: { temperature: 0.45, maxOutputTokens: 360 },
      }),
    });

    if (resp.ok) {
      const data = await resp.json();
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text) return text;
    }
  }

  return null;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const clientIp = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
    .toString()
    .split(',')[0]
    .trim();

  if (isRateLimited(clientIp)) {
    res.status(429).json({ error: 'Tunggu sebentar ya, terlalu banyak pertanyaan dalam semenit.' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const query = typeof body?.message === 'string' ? body.message.trim().slice(0, 500) : '';
  if (!query) {
    res.status(400).json({ error: 'Tulis pertanyaan seputar atur gaji, belanja hemat, atau tabungan dulu ya.' });
    return;
  }

  const articles = await loadArticleIndex(req);
  const matched = selectTopArticles(articles, query, 3);
  const toolRec = selectMatchingTool(query);

  let reply = null;
  let mode = 'grounded-index';

  try {
    const aiReply = await queryLLM(query, body?.history, matched, toolRec);
    if (aiReply) {
      reply = aiReply;
      mode = 'ai-rag';
    }
  } catch {
    // Graceful fallback to deterministic local RAG
  }

  if (!reply) {
    reply = buildGroundedFallbackReply(query, matched, toolRec);
  }

  const recommendations = matched.map((a) => ({
    slug: a.slug,
    title: a.title,
    tag: (a.tags && a.tags[0]) || 'PANDUAN',
  }));

  res.status(200).json({
    reply,
    recommendations,
    tool: toolRec,
    mode,
  });
}
