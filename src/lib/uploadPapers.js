import { isSupabaseConfigured, supabase } from "./supabase";

const allowedTypes = new Set(["application/pdf", "image/png"]);
const maxFileSize = 10 * 1024 * 1024;
const junkFileNames = new Set([".ds_store", "thumbs.db", "desktop.ini", ".gitkeep"]);

function isOsJunkFile(file) {
  const name = String(file?.name || "").trim();
  const lowerName = name.toLowerCase();
  const relPath = String(file?.webkitRelativePath || "").replace(/\\/g, "/");
  const segments = relPath.split("/").filter(Boolean).map((segment) => segment.toLowerCase());
  return (
    segments.includes("__macosx") ||
    junkFileNames.has(lowerName) ||
    lowerName.startsWith("._")
  );
}

function inferMimeType(file) {
  const rawType = String(file?.type || "").trim().toLowerCase();
  if (allowedTypes.has(rawType)) return rawType;
  if (!rawType || rawType === "application/octet-stream" || rawType === "binary/octet-stream") {
    const lowerName = String(file?.name || "").trim().toLowerCase();
    if (lowerName.endsWith(".pdf")) return "application/pdf";
    if (lowerName.endsWith(".png")) return "image/png";
  }
  return rawType;
}

function normalizeFileWithMime(file, mimeType) {
  const currentType = String(file?.type || "").trim().toLowerCase();
  if (currentType === mimeType) return file;
  if (typeof File !== "undefined" && typeof Blob !== "undefined" && file instanceof Blob) {
    const wrapped = new File([file], file.name, {
      type: mimeType,
      lastModified: file.lastModified || Date.now(),
    });
    if (file.webkitRelativePath) {
      try {
        Object.defineProperty(wrapped, "webkitRelativePath", {
          value: file.webkitRelativePath,
          configurable: true,
        });
      } catch {
        // Ignore readonly property assignment errors
      }
    }
    return wrapped;
  }
  return { ...file, type: mimeType };
}

function formatNameList(names) {
  const shown = names.slice(0, 4);
  const suffix = names.length > 4 ? ` and ${names.length - 4} more` : "";
  return `${shown.join(", ")}${suffix}`;
}

export function prepareUploadFiles(fileList, options = {}) {
  const rawFiles = Array.from(fileList || []);
  const isFolder = Boolean(options.isFolder) || rawFiles.some((file) => Boolean(file?.webkitRelativePath));
  const validFiles = [];
  const skippedJunk = [];
  const skippedUnsupported = [];
  const invalidFiles = [];

  for (const file of rawFiles) {
    const fileName = String(file?.name || "unknown file");
    if (isOsJunkFile(file)) {
      skippedJunk.push(fileName);
      continue;
    }

    const mimeType = inferMimeType(file);
    const isAllowedType = allowedTypes.has(mimeType);
    const size = Number(file?.size ?? 0);

    if (!isAllowedType) {
      if (isFolder) {
        skippedUnsupported.push(fileName);
      } else {
        invalidFiles.push({ name: fileName, reason: "must be a PDF or PNG" });
      }
      continue;
    }

    if (size <= 0) {
      invalidFiles.push({ name: fileName, reason: "is empty (0 bytes)" });
      continue;
    }

    if (size > maxFileSize) {
      invalidFiles.push({ name: fileName, reason: "exceeds the 10 MB limit" });
      continue;
    }

    validFiles.push(normalizeFileWithMime(file, mimeType));
  }

  const skippedFiles = [...skippedJunk, ...skippedUnsupported];
  let errorMessage = "";
  let noticeMessage = "";

  if (invalidFiles.length > 0) {
    const detailsList = invalidFiles
      .slice(0, 3)
      .map((item) => `"${item.name}" (${item.reason})`)
      .join(", ");
    const extra = invalidFiles.length > 3 ? ` and ${invalidFiles.length - 3} more` : "";
    errorMessage = `Invalid file${invalidFiles.length === 1 ? "" : "s"}: ${detailsList}${extra}. Each file must be a non-empty PDF or PNG up to 10 MB.`;
  } else if (rawFiles.length > 0 && validFiles.length === 0) {
    const skippedNote = skippedFiles.length ? ` (ignored: ${formatNameList(skippedFiles)})` : "";
    errorMessage = `No valid PDF or PNG files found${skippedNote}.`;
  } else if (validFiles.length > 0 && skippedFiles.length > 0) {
    noticeMessage = `${validFiles.length} valid file${validFiles.length === 1 ? "" : "s"} ready. Skipped ${skippedFiles.length} non-paper/system file${skippedFiles.length === 1 ? "" : "s"} (${formatNameList(skippedFiles)}).`;
  }

  return {
    validFiles,
    skippedFiles,
    skippedJunk,
    skippedUnsupported,
    invalidFiles,
    errorMessage,
    noticeMessage,
    isFolder,
  };
}

export async function uploadPapers({ files, details = {} }) {
  const rawFiles = Array.from(files || []);
  if (!rawFiles.length) throw new Error("Choose at least one PDF or PNG file.");

  const prepared = prepareUploadFiles(rawFiles);
  if (prepared.errorMessage) throw new Error(prepared.errorMessage);
  if (!prepared.validFiles.length) throw new Error("Choose at least one PDF or PNG file.");

  const branch = String(details.branch || "").trim();
  const semester = String(details.semester || details.year || "").trim();
  const rawExamYear = details.examYear ?? details.exam_year ?? "";
  const examYearStr = String(rawExamYear).trim();
  const subject = String(details.subjectName || details.subject || details.title || "").trim();
  const code = String(details.subjectCode || details.code || details.subject_code || "").trim();
  const type = String(details.paperType || details.type || details.examType || details.exam_type || "").trim();
  const cycle = String(details.cycle || "").trim();

  if (!branch || !semester || !examYearStr || !subject || !type) {
    throw new Error("Please complete branch, semester, exam year, subject name, and paper type.");
  }

  const semesterNum = Number(semester);
  if (!Number.isInteger(semesterNum) || semesterNum < 1 || semesterNum > 12) {
    throw new Error("Please select a valid semester (1 to 12).");
  }

  const examYearNum = Number(examYearStr);
  if (!Number.isInteger(examYearNum) || examYearNum < 2000 || examYearNum > 2100) {
    throw new Error("Please select a valid exam year (2000 to 2100).");
  }

  if (!isSupabaseConfigured) {
    throw new Error("Upload service is unavailable because Supabase is not configured.");
  }

  const form = new FormData();
  for (const file of prepared.validFiles) form.append("files", file);
  form.append("branch", branch);
  form.append("semester", String(semesterNum));
  form.append("examYear", String(examYearNum));
  form.append("subjectName", subject);
  form.append("subjectCode", code);
  form.append("paperType", type);
  // Keep legacy/Edge-Function aliases in sync so both contract & snake_case handlers succeed
  form.append("title", subject);
  form.append("subject_code", code);
  form.append("cycle", cycle);
  form.append("exam_year", String(examYearNum));
  form.append("exam_type", type);

  const { data, error } = await supabase.functions.invoke("upload-paper", { body: form });
  if (error) {
    let message = error.message || "The upload service could not complete your request.";
    if (error.context instanceof Response) {
      const rawText = await error.context.text().catch(() => "");
      if (rawText) {
        try {
          const responseBody = JSON.parse(rawText);
          if (responseBody?.error) message = responseBody.error;
          else if (responseBody?.message) message = responseBody.message;
        } catch {
          message = rawText.slice(0, 240);
        }
      }
    }
    throw new Error(message);
  }
  if (!data?.success) throw new Error(data?.error || "Upload failed.");
  return data.count;
}

export async function uploadPaperFiles(filesOrParams, maybeDetails) {
  if (
    filesOrParams &&
    !Array.isArray(filesOrParams) &&
    typeof filesOrParams === "object" &&
    "files" in filesOrParams &&
    maybeDetails === undefined
  ) {
    return uploadPapers(filesOrParams);
  }
  return uploadPapers({ files: filesOrParams, details: maybeDetails || {} });
}
