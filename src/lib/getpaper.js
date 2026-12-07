import catalogPapers from "../data/papers.json";
import { isSupabaseConfigured, supabase } from "./supabase";

const PAGE_SIZE = 1000;

function sanitizePaperUrl(rawUrl) {
  const value = String(rawUrl || "").trim();
  if (!value || value === "#") return "";
  if (/^(?:javascript|data|vbscript):/i.test(value)) return "";
  return value;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function extractDriveFileId(paper) {
  if (paper?.drive_file_id) return String(paper.drive_file_id).trim();
  const rawUrl = sanitizePaperUrl(paper?.file_url || paper?.drive_url);
  if (!rawUrl || !/^https?:\/\/(?:drive|docs)\.google\.com\//i.test(rawUrl)) return "";
  const pathMatch = rawUrl.match(/\/file\/d\/([^/?#]+)/i);
  if (pathMatch?.[1]) return safeDecode(pathMatch[1]);
  const queryMatch = rawUrl.match(/[?&]id=([^&#]+)/i);
  if (queryMatch?.[1]) return safeDecode(queryMatch[1]);
  return "";
}

export function getPaperLinks(paper) {
  const driveId = extractDriveFileId(paper);
  const rawUrl = sanitizePaperUrl(paper?.file_url || paper?.drive_url);
  const viewUrl = driveId
    ? `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view`
    : rawUrl;
  const downloadUrl = driveId
    ? `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`
    : viewUrl;
  const isDirectNonDrive = Boolean(!driveId && downloadUrl);
  const downloadName = isDirectNonDrive ? (paper?.file_name || paper?.title || true) : undefined;
  return { driveId, viewUrl, downloadUrl, isDirectNonDrive, downloadName };
}

function getPaperDedupKeys(paper) {
  const keys = [];
  const branch = String(paper?.branch || "").trim().toLowerCase();
  if (paper?.drive_file_id) keys.push(`drive:${String(paper.drive_file_id).trim()}`);
  if (paper?.id !== undefined && paper?.id !== null && paper?.id !== "") {
    keys.push(`id:${String(paper.id).trim()}`);
  }
  const url = String(paper?.file_url || paper?.drive_url || "").trim();
  if (url) keys.push(`url:${url}`);
  return { keys, branch };
}

export async function getPapers({ search = "", semester = "", year = "", onError } = {}) {
  const rawDbPapers = [];

  if (!isSupabaseConfigured) {
    const configError = new Error("Supabase is not configured; using bundled papers catalog.");
    console.warn(configError.message);
    if (typeof onError === "function") onError(configError);
  } else {
    const seenBatchKeys = new Set();
    for (let from = 0; ; from += PAGE_SIZE) {
      try {
        const { data, error } = await supabase
          .from("papers")
          .select("*")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, from + PAGE_SIZE - 1);

        if (error) {
          console.error("Failed to fetch papers from Supabase:", error);
          if (typeof onError === "function") onError(error);
          break;
        }

        const batch = Array.isArray(data) ? data : [];
        if (!batch.length) break;

        if (from > 0) {
          const allSeen = batch.every((row) => {
            const { keys, branch } = getPaperDedupKeys(row);
            return keys.length > 0 && keys.every((key) => seenBatchKeys.has(`${key}|${branch}`));
          });
          if (allSeen) break;
        }

        for (const row of batch) {
          const { keys, branch } = getPaperDedupKeys(row);
          for (const key of keys) seenBatchKeys.add(`${key}|${branch}`);
          rawDbPapers.push(row);
        }

        if (batch.length < PAGE_SIZE) break;
      } catch (err) {
        console.error("Error fetching papers from Supabase:", err);
        if (typeof onError === "function") onError(err);
        break;
      }
    }
  }

  const dbPapers = [];
  const dbBranchKeys = new Set();

  for (const paper of rawDbPapers) {
    if (!paper || typeof paper !== "object") continue;
    const normalized = {
      ...paper,
      file_url: paper.drive_url || paper.file_url || "",
    };
    const { keys, branch } = getPaperDedupKeys(normalized);
    if (keys.some((key) => dbBranchKeys.has(`${key}|${branch}`))) continue;
    for (const key of keys) {
      dbBranchKeys.add(`${key}|${branch}`);
    }
    dbPapers.push(normalized);
  }

  const merged = [
    ...dbPapers,
    ...catalogPapers.filter((paper) => {
      const { keys, branch } = getPaperDedupKeys(paper);
      return !keys.some((key) => dbBranchKeys.has(`${key}|${branch}`));
    }),
  ];

  const targetSem = semester || year;

  return merged.filter((paper) => {
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      const txt = `${paper.title} ${paper.subject_code || ""} ${paper.branch || ""}`.toLowerCase();
      if (!txt.includes(q)) return false;
    }
    if (targetSem !== "") {
      const semNum = Number(targetSem);
      if (paper.semester !== semNum && paper.year !== semNum) return false;
    }
    return true;
  });
}
