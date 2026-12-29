// ConcursorIA — entrega do banco completo atrás de login (v60).
//
// Só recebe URL assinada quem o servidor reconhece: licença ativa ou
// administração, conferidos pela RPC concursoria_check_license com o
// JWT do próprio usuário (auth.jwt). Sem licença: 403 claro, nenhum
// conteúdo. O arquivo mora no bucket PRIVADO `concursoria-banco`,
// sem leitura pública; a URL assinada dura 5 minutos.
//
// Segredos SOMENTE por variável de ambiente da Edge Function:
//   SUPABASE_URL               URL do projeto Painel-Lima-Virtual
//   SUPABASE_ANON_KEY          chave pública (apikey das chamadas)
//   SUPABASE_SERVICE_ROLE_KEY  chave service_role (só no servidor,
//                              assina a URL do cofre)
// Deploy via GitHub Actions — nunca colar esta função no editor.

const BUCKET = "concursoria-banco";
const OBJECT = "banco-completo.json";
const EXPIRES_IN = 300; // 5 minutos

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !anonKey || !serviceKey) {
    return json({ error: "server_not_configured" }, 500);
  }

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ") || auth.length < 20) {
    return json({ error: "sem_login" }, 401);
  }

  // 1) Quem é e tem direito? A RPC responde pelo e-mail autenticado.
  let check: any = null;
  try {
    const r = await fetch(`${supabaseUrl}/rest/v1/rpc/concursoria_check_license`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!r.ok) return json({ error: "sem_login" }, 401);
    check = await r.json();
  } catch {
    return json({ error: "check_failed" }, 502);
  }

  const allowed = check && (check.status === "active" || check.status === "admin");
  if (!allowed) {
    return json(
      { error: "sem_licenca", status: check?.status ?? "none" },
      403,
    );
  }

  // 2) URL assinada curta do cofre privado (service_role, só servidor).
  try {
    const r = await fetch(
      `${supabaseUrl}/storage/v1/object/sign/${BUCKET}/${OBJECT}`,
      {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ expiresIn: EXPIRES_IN }),
      },
    );
    if (!r.ok) return json({ error: "cofre_indisponivel" }, 502);
    const data = await r.json();
    const signed = data?.signedURL ?? data?.signedUrl ?? "";
    if (!signed) return json({ error: "cofre_indisponivel" }, 502);
    const url = signed.startsWith("http")
      ? signed
      : `${supabaseUrl}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`;
    return json({ ok: true, url, expiresIn: EXPIRES_IN });
  } catch {
    return json({ error: "cofre_indisponivel" }, 502);
  }
});
