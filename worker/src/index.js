/**
 * API do Blog do Nu — Cloudflare Worker + D1
 *
 * Público (chamado pelo blog):
 *   POST /api/v                     registra um acesso           -> { id, k }
 *   POST /api/v/fim                 registra o tempo na página   (sendBeacon)
 *   GET  /api/comentarios?pagina=   comentários aprovados de um post
 *   POST /api/comentarios           envia comentário (fica aguardando aprovação)
 *
 * Painel (senha em ADMIN_PASSWORD, HTTP Basic):
 *   GET  /admin                     página do painel
 *   GET  /admin/api/resumo?dias=30
 *   GET  /admin/api/acessos?ip=&antes=&limite=
 *   GET  /admin/api/comentarios?status=pendente|aprovado
 *   POST /admin/api/comentarios/:id/aprovar
 *   POST /admin/api/comentarios/:id/responder   { texto }
 *   DELETE /admin/api/comentarios/:id
 */
import ADMIN_HTML from "./admin.html";

const DAY_MS = 86_400_000;
const BOT_RE =
  /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|telegram|preview|headless|lighthouse|pagespeed|python|curl|wget|httpclient|okhttp|go-http|java\/|scrapy|monitor|uptime|feed|rss/i;

export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      console.error(err);
      return json({ erro: "Erro interno" }, 500);
    }
  },

  // Limpeza diária: apaga acessos mais antigos que RETENTION_DAYS
  async scheduled(_event, env) {
    const days = Number(env.RETENTION_DAYS) || 365;
    await env.DB.prepare("DELETE FROM visits WHERE ts < ?")
      .bind(Date.now() - days * DAY_MS)
      .run();
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  // ---------- API pública ----------
  if (path.startsWith("/api/")) {
    const origin = request.headers.get("Origin");
    const allowed = allowedOrigins(env);
    if (!origin || !allowed.includes(origin)) {
      return json({ erro: "Origem não permitida" }, 403);
    }
    const cors = corsHeaders(origin);
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    let res;
    if (path === "/api/v" && method === "POST") res = await registerVisit(request, env);
    else if (path === "/api/v/fim" && method === "POST") res = await registerDuration(request, env);
    else if (path === "/api/comentarios" && method === "GET") res = await listComments(url, env);
    else if (path === "/api/comentarios" && method === "POST") res = await createComment(request, env, ctx);
    else res = json({ erro: "Não encontrado" }, 404);

    for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
    return res;
  }

  // ---------- Painel ----------
  if (path === "/admin" || path.startsWith("/admin/")) {
    const denied = await checkAdmin(request, env);
    if (denied) return denied;

    if (path === "/admin" && method === "GET") {
      return new Response(ADMIN_HTML, {
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    // Proteção contra CSRF: só aceita chamadas feitas pelo próprio painel
    if (request.headers.get("X-Admin") !== "1") return json({ erro: "Requisição inválida" }, 400);

    if (path === "/admin/api/resumo" && method === "GET") return adminSummary(url, env);
    if (path === "/admin/api/acessos" && method === "GET") return adminVisits(url, env);
    if (path === "/admin/api/comentarios" && method === "GET") return adminComments(url, env);

    const m = path.match(/^\/admin\/api\/comentarios\/(\d+)(?:\/(aprovar|responder))?$/);
    if (m) {
      const id = Number(m[1]);
      if (m[2] === "aprovar" && method === "POST") return adminApprove(id, env);
      if (m[2] === "responder" && method === "POST") return adminReply(id, request, env);
      if (!m[2] && method === "DELETE") return adminDelete(id, env);
    }
    return json({ erro: "Não encontrado" }, 404);
  }

  if (path === "/") return new Response("API do Blog do Nu", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return new Response("Não encontrado", { status: 404 });
}

// ======================================================================
// Acessos
// ======================================================================

async function registerVisit(request, env) {
  const ua = request.headers.get("User-Agent") || "";
  if (!ua || BOT_RE.test(ua)) return json({ ignorado: true });

  const body = await readJson(request);
  if (!body || typeof body.p !== "string") return json({ erro: "Dados inválidos" }, 400);

  const cf = request.cf || {};
  const origin = request.headers.get("Origin");
  const { browser, os, device } = parseUserAgent(ua);

  // Guarda a origem só quando vem de outro site (navegação interna não interessa)
  let referrer = null;
  let refHost = null;
  if (typeof body.r === "string" && body.r) {
    try {
      const ref = new URL(body.r);
      if (ref.origin !== origin) {
        referrer = clip(ref.href, 500);
        refHost = ref.hostname.replace(/^www\./, "");
      }
    } catch { /* origem inválida: ignora */ }
  }

  const token = crypto.randomUUID();
  const row = await env.DB.prepare(
    `INSERT INTO visits (ts, path, title, referrer, ref_host, ip, country, region, city, as_org,
                         user_agent, browser, os, device, lang, screen, token)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`
  )
    .bind(
      Date.now(),
      clip(body.p, 300),
      clip(body.t, 200),
      referrer,
      refHost,
      clientIp(request),
      cf.country || null,
      cf.region || null,
      cf.city || null,
      cf.asOrganization || null,
      clip(ua, 400),
      browser,
      os,
      device,
      clip(body.l, 20),
      clip(body.s, 20),
      token
    )
    .first();

  return json({ id: row.id, k: token });
}

async function registerDuration(request, env) {
  const body = await readJson(request);
  const seconds = Math.round(Number(body?.d));
  if (!body || !Number.isInteger(body.id) || typeof body.k !== "string" || !Number.isFinite(seconds)) {
    return json({ erro: "Dados inválidos" }, 400);
  }
  await env.DB.prepare("UPDATE visits SET duration = ? WHERE id = ? AND token = ? AND duration IS NULL")
    .bind(Math.min(Math.max(seconds, 0), 7200), body.id, body.k)
    .run();
  return json({ ok: true });
}

// ======================================================================
// Comentários (público)
// ======================================================================

async function listComments(url, env) {
  const page = url.searchParams.get("pagina");
  if (!page) return json({ erro: "Informe a página" }, 400);
  const { results } = await env.DB.prepare(
    `SELECT id, parent_id, author, content, is_admin, created_at
       FROM comments WHERE page_id = ? AND approved = 1 ORDER BY created_at`
  )
    .bind(page)
    .all();
  return json(results, 200, { "Cache-Control": "no-store" });
}

async function createComment(request, env, ctx) {
  const body = await readJson(request);
  if (!body) return json({ erro: "Dados inválidos" }, 400);

  // Campo isca: pessoas não veem, robôs preenchem. Finge sucesso.
  if (body.site) return json({ ok: true, pendente: true });

  const page = clip(body.pagina, 300);
  const author = (body.nome || "").toString().trim();
  const email = (body.email || "").toString().trim();
  const content = (body.texto || "").toString().trim();

  if (!page) return json({ erro: "Página inválida" }, 400);
  if (author.length < 2 || author.length > 50) return json({ erro: "Informe um nome entre 2 e 50 caracteres." }, 400);
  if (email && (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return json({ erro: "E-mail inválido." }, 400);
  }
  if (content.length < 2 || content.length > 3000) {
    return json({ erro: "O comentário deve ter entre 2 e 3000 caracteres." }, 400);
  }

  const ip = clientIp(request);

  // Limite: no máximo 3 comentários a cada 10 minutos por IP
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE ip = ? AND created_at > ?")
    .bind(ip, Date.now() - 10 * 60_000)
    .first();
  if (recent.n >= 3) return json({ erro: "Muitos comentários seguidos. Tente novamente em alguns minutos." }, 429);

  // Antispam opcional com Cloudflare Turnstile
  if (env.TURNSTILE_SECRET) {
    const ok = await verifyTurnstile(env.TURNSTILE_SECRET, body.turnstile, ip);
    if (!ok) return json({ erro: "Não foi possível confirmar que você não é um robô. Tente novamente." }, 400);
  }

  // Resposta: só a um comentário aprovado da mesma página (um nível de profundidade)
  let parentId = null;
  let parentAuthor = null;
  if (body.resposta) {
    const parent = await env.DB.prepare(
      "SELECT id, parent_id, author FROM comments WHERE id = ? AND page_id = ? AND approved = 1"
    )
      .bind(Number(body.resposta), page)
      .first();
    if (!parent) return json({ erro: "Comentário respondido não encontrado." }, 400);
    parentId = parent.parent_id || parent.id;
    parentAuthor = parent.author;
  }

  const comment = {
    pageTitle: clip(body.titulo, 200),
    pageUrl: clip(body.url, 500),
    author,
    email,
    content,
    parentAuthor,
    ip,
    country: request.cf?.country || null,
    city: request.cf?.city || null,
  };

  await env.DB.prepare(
    `INSERT INTO comments (page_id, page_url, page_title, parent_id, author, email, content,
                           ip, country, user_agent, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(
      page,
      clip(body.url, 500),
      clip(body.titulo, 200),
      parentId,
      author,
      email || null,
      content,
      ip,
      request.cf?.country || null,
      clip(request.headers.get("User-Agent"), 400),
      Date.now()
    )
    .run();

  // Aviso por e-mail em segundo plano: não atrasa nem derruba o envio do comentário
  ctx.waitUntil(notifyNewComment(env, request.url, comment));

  return json({ ok: true, pendente: true }, 201);
}

/**
 * Envia um e-mail avisando do comentário novo, pela API do Resend (https://resend.com).
 * Só funciona com os segredos RESEND_API_KEY e NOTIFY_EMAIL definidos; sem eles, não faz nada.
 */
async function notifyNewComment(env, requestUrl, c) {
  if (!env.RESEND_API_KEY || !env.NOTIFY_EMAIL) return;
  try {
    const painel = new URL("/admin", requestUrl).href;
    const pagina = c.pageTitle || c.pageUrl || "um post";
    const local = [c.city, c.country].filter(Boolean).join(", ");
    const de = [c.email, c.ip && `IP ${c.ip}`, local].filter(Boolean).join(" · ");

    const html = `
      <div style="font-family: system-ui, sans-serif; font-size: 15px; line-height: 1.5; color: #191919; max-width: 600px">
        <p style="margin: 0 0 4px"><strong>${escapeHtml(c.author)}</strong>
          ${c.parentAuthor ? `respondeu a <strong>${escapeHtml(c.parentAuthor)}</strong>` : "comentou"} em
          ${c.pageUrl ? `<a href="${escapeHtml(c.pageUrl)}">${escapeHtml(pagina)}</a>` : escapeHtml(pagina)}</p>
        <p style="margin: 0 0 16px; color: #666; font-size: 13px">${escapeHtml(de)}</p>
        <blockquote style="margin: 0 0 20px; padding: 12px 16px; background: #f4f4f4; border-left: 3px solid #257de0; white-space: pre-wrap">${escapeHtml(c.content)}</blockquote>
        <p style="margin: 0"><a href="${escapeHtml(painel)}" style="display: inline-block; padding: 8px 16px; background: #257de0; color: #fff; border-radius: 6px; text-decoration: none">Moderar no painel</a></p>
        <p style="margin: 16px 0 0; color: #666; font-size: 13px">O comentário só aparece no blog depois de aprovado.</p>
      </div>`;

    const text =
      `${c.author} ${c.parentAuthor ? `respondeu a ${c.parentAuthor}` : "comentou"} em ${pagina}\n` +
      `${c.pageUrl || ""}\n${de}\n\n${c.content}\n\nModerar: ${painel}\n`;

    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.NOTIFY_FROM || "Blog do Nu <onboarding@resend.dev>",
        to: [env.NOTIFY_EMAIL],
        // Responder ao e-mail já escreve para quem comentou (se informou o e-mail)
        ...(c.email ? { reply_to: c.email } : {}),
        subject: `Novo comentário de ${c.author} em ${pagina}`.slice(0, 200),
        html,
        text,
      }),
    });
    if (!res.ok) console.error("Falha ao enviar aviso por e-mail:", res.status, await res.text());
  } catch (err) {
    console.error("Falha ao enviar aviso por e-mail:", err);
  }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

async function verifyTurnstile(secret, token, ip) {
  if (!token) return false;
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const data = await res.json();
  return data.success === true;
}

// ======================================================================
// Painel
// ======================================================================

async function checkAdmin(request, env) {
  if (!env.ADMIN_PASSWORD) {
    return new Response("Defina o segredo ADMIN_PASSWORD (veja worker/README.md).", { status: 503 });
  }
  const unauthorized = new Response("Acesso restrito", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Painel do blog", charset="UTF-8"' },
  });
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Basic ")) return unauthorized;

  let password = "";
  try {
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), (c) => c.charCodeAt(0)));
    password = decoded.slice(decoded.indexOf(":") + 1);
  } catch {
    return unauthorized;
  }
  return (await safeEqual(password, env.ADMIN_PASSWORD)) ? null : unauthorized;
}

async function adminSummary(url, env) {
  const days = Math.min(Math.max(Number(url.searchParams.get("dias")) || 30, 1), 3650);
  const since = Date.now() - days * DAY_MS;
  const db = env.DB;

  // Colunas fixas (nunca vêm da URL)
  const top = (col, limit = 10) =>
    db
      .prepare(
        `SELECT COALESCE(${col}, '') AS nome, COUNT(*) AS n
           FROM visits WHERE ts >= ? GROUP BY nome ORDER BY n DESC LIMIT ${limit}`
      )
      .bind(since);

  const [totais, porDia, paginas, paises, cidades, origens, navegadores, sistemas, dispositivos, pendentes] =
    await db.batch([
      db
        .prepare(
          `SELECT COUNT(*) AS visitas, COUNT(DISTINCT ip) AS visitantes, ROUND(AVG(duration)) AS tempo_medio
             FROM visits WHERE ts >= ?`
        )
        .bind(since),
      db
        .prepare(
          `SELECT date(ts / 1000, 'unixepoch', '-3 hours') AS dia, COUNT(*) AS visitas, COUNT(DISTINCT ip) AS visitantes
             FROM visits WHERE ts >= ? GROUP BY dia ORDER BY dia`
        )
        .bind(since),
      db
        .prepare(
          `SELECT path AS nome, MAX(title) AS titulo, COUNT(*) AS n
             FROM visits WHERE ts >= ? GROUP BY path ORDER BY n DESC LIMIT 15`
        )
        .bind(since),
      top("country"),
      db
        .prepare(
          `SELECT COALESCE(city, '') || '|' || COALESCE(country, '') AS nome, COUNT(*) AS n
             FROM visits WHERE ts >= ? GROUP BY nome ORDER BY n DESC LIMIT 10`
        )
        .bind(since),
      top("ref_host"),
      top("browser"),
      top("os"),
      top("device"),
      db.prepare("SELECT COUNT(*) AS n FROM comments WHERE approved = 0"),
    ]);

  return json({
    dias: days,
    totais: totais.results[0],
    porDia: porDia.results,
    paginas: paginas.results,
    paises: paises.results,
    cidades: cidades.results,
    origens: origens.results,
    navegadores: navegadores.results,
    sistemas: sistemas.results,
    dispositivos: dispositivos.results,
    comentariosPendentes: pendentes.results[0].n,
  });
}

async function adminVisits(url, env) {
  const ip = url.searchParams.get("ip") || null;
  const before = Number(url.searchParams.get("antes")) || null;
  const limit = Math.min(Math.max(Number(url.searchParams.get("limite")) || 100, 1), 500);
  const { results } = await env.DB.prepare(
    `SELECT id, ts, ip, country, region, city, as_org, path, title, referrer,
            browser, os, device, lang, screen, duration, user_agent
       FROM visits
      WHERE (?1 IS NULL OR ip = ?1) AND (?2 IS NULL OR id < ?2)
      ORDER BY id DESC LIMIT ?3`
  )
    .bind(ip, before, limit)
    .all();
  return json(results);
}

async function adminComments(url, env) {
  const approved = url.searchParams.get("status") === "aprovado" ? 1 : 0;
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.page_id, c.page_url, c.page_title, c.parent_id, c.author, c.email, c.content,
            c.is_admin, c.approved, c.ip, c.country, c.created_at,
            p.author AS parent_author
       FROM comments c LEFT JOIN comments p ON p.id = c.parent_id
      WHERE c.approved = ?
      ORDER BY c.created_at DESC LIMIT 300`
  )
    .bind(approved)
    .all();
  return json(results);
}

async function adminApprove(id, env) {
  const r = await env.DB.prepare("UPDATE comments SET approved = 1 WHERE id = ?").bind(id).run();
  return r.meta.changes ? json({ ok: true }) : json({ erro: "Comentário não encontrado" }, 404);
}

async function adminDelete(id, env) {
  // Apaga também as respostas
  const r = await env.DB.prepare("DELETE FROM comments WHERE id = ?1 OR parent_id = ?1").bind(id).run();
  return r.meta.changes ? json({ ok: true }) : json({ erro: "Comentário não encontrado" }, 404);
}

async function adminReply(id, request, env) {
  const body = await readJson(request);
  const content = (body?.texto || "").toString().trim();
  if (content.length < 1 || content.length > 3000) return json({ erro: "Resposta vazia ou longa demais" }, 400);

  const parent = await env.DB.prepare("SELECT * FROM comments WHERE id = ?").bind(id).first();
  if (!parent) return json({ erro: "Comentário não encontrado" }, 404);

  // Responder a um comentário pendente também o aprova
  await env.DB.batch([
    env.DB.prepare("UPDATE comments SET approved = 1 WHERE id = ?").bind(id),
    env.DB.prepare(
      `INSERT INTO comments (page_id, page_url, page_title, parent_id, author, content, is_admin, approved, created_at)
       VALUES (?,?,?,?,?,?,1,1,?)`
    ).bind(
      parent.page_id,
      parent.page_url,
      parent.page_title,
      parent.parent_id || parent.id,
      env.ADMIN_NAME || "Autor",
      content,
      Date.now()
    ),
  ]);
  return json({ ok: true }, 201);
}

// ======================================================================
// Utilitários
// ======================================================================

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });
}

async function readJson(request) {
  try {
    const text = await request.text();
    if (text.length > 20_000) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function clip(value, max) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim();
  return s ? s.slice(0, max) : null;
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For")?.split(",")[0].trim() || null;
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

function parseUserAgent(ua) {
  let browser = "Outro";
  if (/Edg(e|A|iOS)?\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/SamsungBrowser/.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS/.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS/.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "Safari";

  let os = "Outro";
  if (/Windows NT/.test(ua)) os = "Windows";
  else if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Linux/.test(ua)) os = "Linux";

  let device = "Computador";
  if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) device = "Tablet";
  else if (/Mobi|iPhone|iPod/.test(ua)) device = "Celular";

  return { browser, os, device };
}
