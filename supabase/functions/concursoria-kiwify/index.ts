// ConcursorIA — webhook Kiwify -> licença SEEDF 2027 Completo (180 dias).
//
// Segredos SOMENTE por variável de ambiente da Edge Function (nunca aqui):
//   KIWIFY_WEBHOOK_TOKEN       token configurado no webhook da Kiwify
//   SUPABASE_URL               URL do projeto Painel-Lima-Virtual
//   SUPABASE_SERVICE_ROLE_KEY  chave service_role (só no servidor)
// Deploy via GitHub Actions (padrão SWIRI/Dataservice) — nunca colar esta
// função no editor do Supabase. Instruções no relatório QA-COMERCIAL.md.
//
// Venda aprovada: cria/renova a licença do e-mail do comprador por 180 dias
// (renovação soma ao prazo restante). Reembolso/chargeback/cancelamento:
// suspende. Mesmo pedido reenviado não estende o prazo duas vezes.

const PLAN = "seedf2027-completo";
const DAYS = 180;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// A Kiwify já variou o formato do payload entre versões; lemos defensivamente.
function pick(obj: any, paths: string[]): string {
  for (const p of paths) {
    let cur = obj;
    for (const part of p.split(".")) cur = cur?.[part];
    if (typeof cur === "string" && cur.trim()) return cur.trim();
    if (typeof cur === "number") return String(cur);
  }
  return "";
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const expected = Deno.env.get("KIWIFY_WEBHOOK_TOKEN") ?? "";
  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!expected || !supabaseUrl || !serviceKey) {
    return json({ error: "server_not_configured" }, 500);
  }

  let payload: any = null;
  try {
    payload = await req.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const url = new URL(req.url);
  const given =
    url.searchParams.get("token") ??
    req.headers.get("x-kiwify-token") ??
    req.headers.get("x-webhook-token") ??
    pick(payload, ["token", "webhook_token"]);
  if (!safeEqual(given ?? "", expected)) {
    return json({ error: "invalid_token" }, 401);
  }

  // Evento de teste da Kiwify (johndoe@example.com) não cria licença.
  const rawEmail = pick(payload, ["Customer.email", "customer.email", "email", "buyer.email"]).toLowerCase();
  if (rawEmail.endsWith("@example.com") || payload?.test === true || payload?.is_test === true) {
    return json({ ok: true, ignored: "test_event" });
  }

  const email = pick(payload, [
    "Customer.email",
    "customer.email",
    "buyer.email",
    "email",
    "data.Customer.email",
    "data.customer.email",
  ]).toLowerCase();
  const orderId = pick(payload, [
    "order_id",
    "order.id",
    "id",
    "data.order_id",
    "data.id",
  ]);
  const event = pick(payload, [
    "webhook_event_type",
    "event",
    "order_status",
    "status",
    "data.webhook_event_type",
    "data.order_status",
    "data.status",
  ]).toLowerCase();

  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return json({ error: "buyer_email_missing" }, 422);
  }

  const approved = /(approved|paid|aprovad|pago|completed|complete)/.test(event);
  const revoked = /(refund|reembols|chargeback|cancel|estorn|dispute)/.test(event);
  if (!approved && !revoked) {
    // Evento que não muda a licença (ex.: boleto gerado, carrinho abandonado).
    return json({ ok: true, ignored: event || "unknown" });
  }

  const rest = `${supabaseUrl}/rest/v1/concursoria_licenses`;
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  // Licença atual deste e-mail (se houver), para renovação e idempotência.
  const sel = await fetch(
    `${rest}?email=eq.${encodeURIComponent(email)}&plan=eq.${PLAN}` +
      `&select=email,expires_at,status,kiwify_order_id&limit=1`,
    { headers },
  );
  if (!sel.ok) return json({ error: "db_read_failed" }, 502);
  const rows = await sel.json().catch(() => []);
  const current = Array.isArray(rows) ? rows[0] : null;

  if (revoked) {
    if (!current) return json({ ok: true, note: "no_license_to_suspend" });
    const upd = await fetch(
      `${rest}?email=eq.${encodeURIComponent(email)}&plan=eq.${PLAN}`,
      {
        method: "PATCH",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify({
          status: "suspended",
          origin: "kiwify",
          kiwify_order_id: orderId || current.kiwify_order_id,
          updated_at: new Date().toISOString(),
        }),
      },
    );
    if (!upd.ok) return json({ error: "db_write_failed" }, 502);
    return json({ ok: true, action: "suspended", email });
  }

  // Idempotência: mesmo pedido já processado não estende de novo.
  if (orderId && current?.kiwify_order_id === orderId && current?.status === "active") {
    return json({ ok: true, action: "already_processed", email, expires_at: current.expires_at });
  }

  const now = Date.now();
  const currentExp = current?.expires_at ? Date.parse(current.expires_at) : 0;
  const base = current?.status === "active" && currentExp > now ? currentExp : now;
  const expiresAt = new Date(base + DAYS * 24 * 60 * 60 * 1000).toISOString();

  const upsert = await fetch(`${rest}?on_conflict=email,plan`, {
    method: "POST",
    headers: {
      ...headers,
      Prefer: "resolution=merge-duplicates,return=representation",
    },
    body: JSON.stringify({
      email,
      plan: PLAN,
      starts_at: new Date(now).toISOString(),
      expires_at: expiresAt,
      origin: "kiwify",
      status: "active",
      kiwify_order_id: orderId || null,
      updated_at: new Date(now).toISOString(),
    }),
  });
  // O índice único é (lower(email), plan); se o PostgREST recusar o
  // on_conflict simples, cai para PATCH/INSERT manual.
  if (!upsert.ok) {
    const body = {
      plan: PLAN,
      starts_at: new Date(now).toISOString(),
      expires_at: expiresAt,
      origin: "kiwify",
      status: "active",
      kiwify_order_id: orderId || null,
      updated_at: new Date(now).toISOString(),
    };
    const write = current
      ? await fetch(`${rest}?email=eq.${encodeURIComponent(email)}&plan=eq.${PLAN}`, {
          method: "PATCH",
          headers: { ...headers, Prefer: "return=minimal" },
          body: JSON.stringify(body),
        })
      : await fetch(rest, {
          method: "POST",
          headers: { ...headers, Prefer: "return=minimal" },
          body: JSON.stringify({ email, ...body }),
        });
    if (!write.ok) return json({ error: "db_write_failed" }, 502);
  }

  return json({ ok: true, action: current ? "renewed" : "created", email, expires_at: expiresAt });
});
