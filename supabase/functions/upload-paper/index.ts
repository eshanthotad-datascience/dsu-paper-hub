import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const maxFileSize = 10 * 1024 * 1024;
const allowedTypes = new Set(["application/pdf", "image/png"]);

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

function safeName(name: string) {
  return name.replace(/[^a-zA-Z0-9._ -]/g, "_");
}

function resolveMimeType(file: File): string {
  const rawType = String(file.type || "").trim().toLowerCase();
  if (allowedTypes.has(rawType)) return rawType;
  if (!rawType || rawType === "application/octet-stream" || rawType === "binary/octet-stream") {
    const lowerName = String(file.name || "").trim().toLowerCase();
    if (lowerName.endsWith(".pdf")) return "application/pdf";
    if (lowerName.endsWith(".png")) return "image/png";
  }
  return rawType;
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

async function uploadToDrive(file: File, mimeType: string, token: string, folderId: string) {
  const boundary = `dsu-paper-${crypto.randomUUID()}`;
  const metadata = { name: safeName(file.name), mimeType, parents: [folderId] };
  const body = new Blob([`--${boundary}\r\n`, "Content-Type: application/json; charset=UTF-8\r\n\r\n", JSON.stringify(metadata), `\r\n--${boundary}\r\n`, `Content-Type: ${mimeType}\r\n\r\n`, await file.arrayBuffer(), `\r\n--${boundary}--`]);
  const uploadResponse = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body,
  });
  const driveFile = await safeParseJson(uploadResponse);
  const fileId = typeof driveFile?.id === "string" ? driveFile.id : "";
  if (!uploadResponse.ok || !fileId) {
    const upstreamErr = driveFile?.error as { message?: unknown } | undefined;
    const errMsg = typeof upstreamErr?.message === "string" ? upstreamErr.message : "";
    throw new HttpError(`Google Drive upload failed (HTTP ${uploadResponse.status})${errMsg ? `: ${errMsg}` : "."}`, 502);
  }
  const encodedId = encodeURIComponent(fileId);
  const permissionResponse = await fetch(`https://www.googleapis.com/drive/v3/files/${encodedId}/permissions`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ type: "anyone", role: "reader" }),
  });
  if (!permissionResponse.ok) {
    await fetch(`https://www.googleapis.com/drive/v3/files/${encodedId}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    throw new HttpError(`Could not set the file's viewing permission (HTTP ${permissionResponse.status}).`, 502);
  }
  return { id: fileId, url: `https://drive.google.com/file/d/${encodedId}/view` };
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response({ error: "POST only" }, 405);
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const folderId = Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
    if (!supabaseUrl || !serviceRoleKey || !folderId) throw new HttpError("Upload service has not been configured.", 500);
    const form = await request.formData();
    const files = form.getAll("files").filter((value): value is File => value instanceof File);
    const title = String(form.get("title") ?? form.get("subjectName") ?? form.get("subject") ?? "").trim();
    const branch = String(form.get("branch") ?? "").trim();
    const cycle = String(form.get("cycle") ?? "").trim();
    const subjectCode = String(form.get("subject_code") ?? form.get("subjectCode") ?? form.get("code") ?? "").trim();
    const semesterRaw = String(form.get("semester") ?? form.get("year") ?? "").trim();
    const examYearRaw = String(form.get("exam_year") ?? form.get("examYear") ?? "").trim();
    const examType = String(form.get("exam_type") ?? form.get("examType") ?? form.get("paperType") ?? form.get("type") ?? "").trim();
    if (!files.length || !title || !branch || !semesterRaw || !examYearRaw || !examType) return response({ error: "Please complete the paper details and choose at least one file." }, 400);
    if (cycle && cycle !== "Chemistry cycle" && cycle !== "Physics cycle") return response({ error: "Invalid cycle." }, 400);
    const semester = Number(semesterRaw);
    const examYear = Number(examYearRaw);
    if (!Number.isInteger(semester) || !Number.isInteger(examYear) || semester < 1 || semester > 12 || examYear < 2000 || examYear > 2100) return response({ error: "Check semester and exam year." }, 400);
    const preparedFiles = files.map((file) => ({ file, mimeType: resolveMimeType(file) }));
    if (preparedFiles.some(({ file, mimeType }) => !allowedTypes.has(mimeType) || file.size === 0 || file.size > maxFileSize)) return response({ error: "Only PDFs or PNGs up to 10 MB each are allowed." }, 400);
    const token = await getGoogleAccessToken();
    const adminClient = createClient(supabaseUrl, serviceRoleKey);
    const batchId = crypto.randomUUID();
    const uploaded: Array<{ id: string; url: string }> = [];
    const rows = [];
    try {
      for (const { file, mimeType } of preparedFiles) {
        const driveFile = await uploadToDrive(file, mimeType, token, folderId);
        uploaded.push(driveFile);
        rows.push({ title: preparedFiles.length === 1 ? title : `${title} - ${file.name}`, subject_code: subjectCode || null, branch, cycle: cycle || null, semester, exam_year: examYear, exam_type: examType, drive_file_id: driveFile.id, drive_url: driveFile.url, file_name: file.name, file_type: mimeType, file_size: file.size, upload_batch_id: batchId });
      }
      const { error: databaseError } = await adminClient.from("papers").insert(rows);
      if (databaseError) {
        throw new HttpError(`Could not save paper details: ${databaseError.message}`, 500);
      }
    } catch (batchError) {
      if (uploaded.length) {
        await Promise.allSettled(uploaded.map(({ id }) => fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })));
      }
      throw batchError;
    }
    return response({ success: true, count: rows.length });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Upload failed.";
    console.error("upload-paper error:", status, message);
    return response({ error: message }, status);
  }
});
