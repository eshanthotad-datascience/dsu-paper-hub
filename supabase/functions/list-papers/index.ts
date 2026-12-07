import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};
const PAGE_SIZE = 1000;
const DRIVE_CHECK_CONCURRENCY = 8;

class HttpError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

function response(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

async function safeParseJson(res: Response): Promise<Record<string, unknown> | null> {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function getGoogleAccessToken() {
  const clientId = Deno.env.get("GOOGLE_CLIENT_ID");
  const clientSecret = Deno.env.get("GOOGLE_CLIENT_SECRET");
  const refreshToken = Deno.env.get("GOOGLE_REFRESH_TOKEN");
  if (!clientId || !clientSecret || !refreshToken) throw new HttpError("Google Drive has not been configured.", 500);

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  const tokenData = await safeParseJson(tokenResponse);
  const accessToken = typeof tokenData?.access_token === "string" ? tokenData.access_token : "";
  if (!tokenResponse.ok || !accessToken) {
    const oauthError = typeof tokenData?.error === "string" ? tokenData.error : "";
    const oauthDescription = typeof tokenData?.error_description === "string" ? tokenData.error_description : "";
    if (oauthError === "invalid_grant") {
      throw new HttpError("Google authorization failed (invalid_grant): Google Drive refresh token is expired or revoked; re-authorize Google Drive.", 502);
    }
    const detail = oauthError ? ` (${oauthError})` : ` (HTTP ${tokenResponse.status})`;
    const suffix = oauthDescription ? `: ${oauthDescription}` : ".";
    throw new HttpError(`Google authorization failed${detail}${suffix}`, 502);
  }
  return accessToken;
}

async function isAvailableInDrive(fileId: string, token: string) {
  const driveResponse = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,trashed`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (driveResponse.status === 404) return false;
  if (!driveResponse.ok) return true;
  const file = await safeParseJson(driveResponse);
  if (!file) return true;
  return !file.trashed;
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex++;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  });
  await Promise.all(runners);
  return results;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "GET") return response({ error: "GET only" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) throw new HttpError("Paper service has not been configured.", 500);

    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const papers: Array<Record<string, unknown>> = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: batch, error: queryError } = await adminClient
        .from("papers")
        .select("*")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE_SIZE - 1);
      if (queryError) throw new HttpError("Could not load papers.", 500);
      if (!batch || !batch.length) break;
      papers.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }

    const token = await getGoogleAccessToken();
    const checks = await mapWithConcurrency(papers, DRIVE_CHECK_CONCURRENCY, async (paper) => {
      const driveId = typeof paper.drive_file_id === "string" ? paper.drive_file_id : "";
      if (!driveId) return { paper, ok: false };
      const ok = await isAvailableInDrive(driveId, token);
      return { paper, ok };
    });

    const missingIds: string[] = [];
    const available = [];
    for (const { paper, ok } of checks) {
      if (!ok) {
        if (typeof paper.id === "string") missingIds.push(paper.id);
      } else {
        available.push({ ...paper, file_url: paper.drive_url });
      }
    }

    if (missingIds.length) {
      for (let i = 0; i < missingIds.length; i += 100) {
        const { error: deleteError } = await adminClient.from("papers").delete().in("id", missingIds.slice(i, i + 100));
        if (deleteError) throw new HttpError("Could not remove unavailable papers.", 500);
      }
    }

    return response({ papers: available, removed: missingIds.length });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not load papers.";
    console.error("list-papers error:", status, message);
    return response({ error: message }, status);
  }
});
