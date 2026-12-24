import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, BookOpen, BriefcaseBusiness, Calculator, Camera, Check, Copy, Download, FileUp, FolderUp, GraduationCap, MessageCircle, Moon, Search, Sun, Upload, Volume2, VolumeX } from "lucide-react";
import { getPaperLinks, getPapers } from "./lib/getpaper";
import { isSupabaseConfigured, supabase } from "./lib/supabase";
import { prepareUploadFiles, uploadPapers } from "./lib/uploadPapers";
import AttendanceCalculator from "./components/AttendanceCalculator";
import "./App.css";

const years = [
  { value: "1", label: "Year 1 (1st & 2nd Sem)" },
  { value: "2", label: "Year 2 (3rd & 4th Sem)" },
  { value: "3", label: "Year 3 (5th & 6th Sem)" },
  { value: "4", label: "Year 4 (7th & 8th Sem)" },
];

const examYears = ["2026", "2025", "2024", "2023", "2022", "2021"];

const semesters = [
  { value: "1", label: "Semester 1 (1st Year)" },
  { value: "2", label: "Semester 2 (1st Year)" },
  { value: "3", label: "Semester 3 (2nd Year)" },
  { value: "4", label: "Semester 4 (2nd Year)" },
  { value: "5", label: "Semester 5 (3rd Year)" },
  { value: "6", label: "Semester 6 (3rd Year)" },
  { value: "7", label: "Semester 7 (4th Year)" },
  { value: "8", label: "Semester 8 (4th Year)" },
];

function SelectField({ label, value, onChange, children }) {
  return <label className="field"><span>{label}</span><select value={value} onChange={onChange}>{children}</select></label>;
}

export default function App() {
  const introVideo = useRef(null);
  const fileInputRef = useRef(null);
  const folderInputRef = useRef(null);
  const resultsHeadingRef = useRef(null);
  const discordTimeoutRef = useRef(null);
  const [showIntro, setShowIntro] = useState(true);
  const [discordCopyState, setDiscordCopyState] = useState("idle");
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [visitorCount, setVisitorCount] = useState(null);
  const [visitorUnavailable, setVisitorUnavailable] = useState(() => !isSupabaseConfigured);
  const [page, setPage] = useState("browse");
  const [theme, setTheme] = useState("light");
  const [papers, setPapers] = useState([]);
  const [catalogNotice, setCatalogNotice] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ branch: "", year: "", semester: "", examYear: "", type: "" });
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState({ branch: "", year: "", semester: "", examYear: "2026", subject: "", code: "", type: "" });
  const [fileName, setFileName] = useState("");
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [uploadStatus, setUploadStatus] = useState(null);
  const [isUploading, setIsUploading] = useState(false);
  const [visibleCount, setVisibleCount] = useState(36);
  const [gpaNoticeOpen, setGpaNoticeOpen] = useState(false);
  const gpaNoticeTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (discordTimeoutRef.current) window.clearTimeout(discordTimeoutRef.current);
      if (gpaNoticeTimeoutRef.current) window.clearTimeout(gpaNoticeTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getPapers({
      onError: () => {
        if (!cancelled) {
          setCatalogNotice("Live paper database sync is unavailable; showing bundled papers.");
        }
      },
    })
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setPapers(data);
      })
      .catch((error) => {
        console.error("Failed to load papers:", error);
        if (!cancelled) {
          setCatalogNotice("Live paper database sync is unavailable; showing bundled papers.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!isSupabaseConfigured) {
      return () => { cancelled = true; };
    }

    let hasVisited = false;
    try {
      hasVisited = localStorage.getItem("dsu-paper-hub-visitor-recorded") === "true";
    } catch {
      hasVisited = false;
    }

    Promise.resolve(supabase.rpc("record_site_visit", { should_increment: !hasVisited }))
      .then(({ data, error }) => {
        if (cancelled) return;
        const isValidCount =
          (typeof data === "number" || (typeof data === "string" && data.trim() !== "")) &&
          Number.isFinite(Number(data));
        if (!error && isValidCount) {
          setVisitorCount(Number(data));
          if (!hasVisited) {
            try {
              localStorage.setItem("dsu-paper-hub-visitor-recorded", "true");
            } catch {
              // Ignore storage errors
            }
          }
        } else {
          console.warn("Visitor counter unavailable:", error || "Invalid response");
          setVisitorUnavailable(true);
        }
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn("Visitor counter request failed:", error);
        setVisitorUnavailable(true);
      });

    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!showIntro || !introVideo.current) return;
    const video = introVideo.current;
    video.muted = false;
    video.volume = 1;
    video.play().then(() => setSoundEnabled(true)).catch(() => {
      video.muted = true;
      video.play().catch(() => {});
      setSoundEnabled(false);
    });
  }, [showIntro]);

  const displayedPapers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return papers.filter((paper) => {
      const { viewUrl } = getPaperLinks(paper);
      if (!viewUrl) return false;
      const sem = parseInt(paper.semester || paper.year || 1, 10);
      const studyYear = Math.ceil(sem / 2);

      if (needle) {
        const text = `${paper.title} ${paper.subject_code || ""} ${paper.branch || ""} ${paper.exam_year || ""} sem ${sem} semester ${sem} year ${studyYear} ${paper.exam_type || ""}`.toLowerCase();
        if (!text.includes(needle)) return false;
      }
      if (filters.branch) {
        const paperBranch = (paper.branch || "").trim().toLowerCase();
        const filterBranch = filters.branch.trim().toLowerCase();
        const isCommon = paperBranch.includes("all branches") || paperBranch.includes("common") || !paperBranch;
        const matches = paperBranch === filterBranch;
        if (!isCommon && !matches) return false;
      }
      if (filters.year) {
        if (String(studyYear) !== String(filters.year)) return false;
      }
      if (filters.semester) {
        if (String(paper.semester || "") !== String(filters.semester)) return false;
      }
      if (filters.examYear) {
        if (String(paper.exam_year || "") !== String(filters.examYear)) return false;
      }
      if (filters.type && paper.exam_type !== filters.type) {
        return false;
      }
      return true;
    });
  }, [filters, papers, search]);
  const setFilter = (name) => (event) => {
    setFilters((current) => ({ ...current, [name]: event.target.value }));
    setVisibleCount(36);
  };
  const setFormField = (name) => (event) => setForm((current) => ({ ...current, [name]: event.target.value }));
  const handleSearchChange = (event) => {
    setSearch(event.target.value);
    setVisibleCount(36);
  };
  const handleSearchSubmit = (event) => {
    event.preventDefault();
    setSearch((current) => current.trim());
    setVisibleCount(36);
    resultsHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    resultsHeadingRef.current?.focus({ preventScroll: true });
  };
  const selectFiles = (fileList, source = "file") => {
    if (source === "file" && folderInputRef.current) folderInputRef.current.value = "";
    if (source === "folder" && fileInputRef.current) fileInputRef.current.value = "";

    const rawFiles = Array.from(fileList || []);
    if (!rawFiles.length) {
      setSelectedFiles([]);
      setFileName("");
      setUploadStatus(null);
      return;
    }

    const prepared = prepareUploadFiles(rawFiles, { isFolder: source === "folder" });

    if (prepared.errorMessage) {
      setSelectedFiles(rawFiles);
      setFileName(
        prepared.validFiles.length === 1
          ? prepared.validFiles[0].name
          : prepared.validFiles.length > 1
            ? `${prepared.validFiles.length} valid files`
            : rawFiles.length === 1
              ? rawFiles[0].name
              : `${rawFiles.length} files selected`
      );
      setUploadStatus({ type: "error", message: prepared.errorMessage });
      return;
    }

    setSelectedFiles(prepared.validFiles);
    setFileName(
      prepared.validFiles.length === 1
        ? prepared.validFiles[0].name
        : `${prepared.validFiles.length} files selected`
    );
    setUploadStatus(
      prepared.noticeMessage ? { type: "info", message: prepared.noticeMessage } : null
    );
  };
  const submitUpload = async (event) => {
    event.preventDefault();
    setIsUploading(true);
    setUploadStatus(null);
    try {
      const count = await uploadPapers({ files: selectedFiles, details: form });
      setUploadStatus({
        type: "success",
        message: `${count} paper${count === 1 ? "" : "s"} uploaded successfully.`,
      });
      setSelectedFiles([]);
      setFileName("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (folderInputRef.current) folderInputRef.current.value = "";
      getPapers({
        onError: () => {
          setCatalogNotice("Live paper database sync is unavailable; showing bundled papers.");
        },
      })
        .then((data) => {
          if (Array.isArray(data)) {
            setPapers(data);
            setCatalogNotice("");
          }
        })
        .catch(() => {});
    } catch (error) {
      setUploadStatus({
        type: "error",
        message: error.message || "Upload failed. Please try again.",
      });
    } finally {
      setIsUploading(false);
    }
  };
  const resetFilters = () => {
    setSearch("");
    setFilters({ branch: "", year: "", semester: "", examYear: "", type: "" });
    setVisibleCount(36);
  };
  const branches = [
    "Computer Science & Engineering (CSE)",
    "Artificial Intelligence & Machine Learning (AIML)",
    "Data Science",
    "Cyber Security",
    "AI & Data Science",
    "Artificial Intelligence & Robotics",
    "Computer Science & Technology (CST)",
    "Electronics & Communication Engineering (ECE)",
    "Aerospace Engineering",
    "Mechanical Engineering",
    "Open Electives (OE)",
    "Institutional Electives",
  ];

  const enableIntroSound = async () => {
    if (!introVideo.current) return;
    if (introVideo.current.ended) introVideo.current.currentTime = 0;
    introVideo.current.muted = false;
    introVideo.current.volume = 1;
    await introVideo.current.play().then(() => setSoundEnabled(true)).catch(() => {});
  };
  const toggleIntroSound = () => {
    if (soundEnabled) {
      if (introVideo.current) introVideo.current.muted = true;
      setSoundEnabled(false);
      return;
    }
    enableIntroSound();
  };
  const leaveIntro = () => {
    introVideo.current?.pause();
    setShowIntro(false);
  };
  const goToAttendance = () => {
    introVideo.current?.pause();
    setPage("attendance");
    setShowIntro(false);
  };
  const handleGpaUnderConstruction = () => {
    setGpaNoticeOpen(true);
    if (gpaNoticeTimeoutRef.current) window.clearTimeout(gpaNoticeTimeoutRef.current);
    gpaNoticeTimeoutRef.current = window.setTimeout(() => {
      setGpaNoticeOpen(false);
      gpaNoticeTimeoutRef.current = null;
    }, 2200);
  };
  const copyDiscord = async () => {
    const handle = "__eshxxn.";
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(handle);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== "undefined") {
      const textarea = document.createElement("textarea");
      try {
        textarea.value = handle;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.left = "-9999px";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      } finally {
        if (textarea.parentNode) textarea.parentNode.removeChild(textarea);
      }
    }

    setDiscordCopyState(copied ? "copied" : "failed");
    if (discordTimeoutRef.current) window.clearTimeout(discordTimeoutRef.current);
    discordTimeoutRef.current = window.setTimeout(() => {
      setDiscordCopyState("idle");
      discordTimeoutRef.current = null;
    }, copied ? 1800 : 2600);
  };

  if (showIntro) return <main className="intro-page">
    <video ref={introVideo} className="intro-video" src="/eshxxn-intro.mp4" autoPlay playsInline aria-label="Anime edit background video" />
    <div className="intro-shade" />
    <section className="intro-content">
      <p className="intro-kicker">DSU HUB</p>
      <h1>MADE BY <span>ESHXXN <i>&amp;</i> ADARXXH</span></h1>
      <p className="intro-branch">CSE BRANCH</p>
      <p className="intro-copy">A student-built platform to find DSU question papers, track live attendance &amp; calculate what-if bunking scenarios. Built by students, for students.</p>
      <div className="intro-actions">
        <button className="intro-enter" onClick={leaveIntro}>Enter DSU Hub <ArrowRight size={18} /></button>
        <button className="intro-attendance" onClick={goToAttendance}><Calculator size={18} /> Attendance Calculator</button>
        <span className={`under-construction-wrap intro ${gpaNoticeOpen ? "is-open" : ""}`}>
          <button
            type="button"
            className="intro-attendance under-construction-btn"
            aria-disabled="true"
            onClick={handleGpaUnderConstruction}
          >
            <GraduationCap size={18} /> SGPA / CGPA
          </button>
          <span className="under-construction-tooltip" role="status">Under Construction</span>
        </span>
        <button className="intro-sound" onClick={toggleIntroSound}>{soundEnabled ? <VolumeX size={18} /> : <Volume2 size={18} />}{soundEnabled ? "Mute sound" : "Enable sound"}</button>
      </div>
      <div className="intro-socials">
        <a href="https://www.instagram.com/urfavv.eshxxn_/" target="_blank" rel="noreferrer"><Camera size={18} /> ESHXXN Instagram</a>
        <a href="https://www.linkedin.com/in/eshan-thotad-606876282/" target="_blank" rel="noreferrer"><BriefcaseBusiness size={18} /> LinkedIn</a>
        <a href="https://github.com/eshanthotad-datascience" target="_blank" rel="noreferrer"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.04 11.04 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.26 5.67.42.36.79 1.07.79 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" /></svg> GitHub</a>
        <button onClick={copyDiscord}><MessageCircle size={18} /> {discordCopyState === "copied" ? "Discord copied" : discordCopyState === "failed" ? "Copy failed: __eshxxn." : "Discord: __eshxxn."} <Copy size={15} /></button>
      </div>
    </section>
    <div className="intro-meta"><p>FULL VIDEO · ORIGINAL AUDIO</p><p>{visitorUnavailable ? "Visitors unavailable" : visitorCount === null ? "Loading visitors…" : `${visitorCount.toLocaleString()} visitors`}</p></div>
  </main>;

  return <div className={`app-shell ${theme === "dark" ? "dark-theme" : ""}`}>
    <header className="site-header"><button className="brand" onClick={() => setPage("browse")}><span className="brand-icon"><BookOpen size={20} /></span>DSU Hub</button><nav><button className="theme-button" onClick={() => setTheme((current) => current === "light" ? "dark" : "light")} aria-label="Change colour theme">{theme === "light" ? <Moon size={18} /> : <Sun size={18} />}</button><button className={page === "browse" ? "nav-link active" : "nav-link"} onClick={() => setPage("browse")}>Browse papers</button><button className={page === "attendance" ? "nav-link active" : "nav-link"} onClick={() => setPage("attendance")}>Attendance</button><span className={`under-construction-wrap nav ${gpaNoticeOpen ? "is-open" : ""}`}><button type="button" className="nav-link under-construction-btn" aria-disabled="true" onClick={handleGpaUnderConstruction}>SGPA / CGPA</button><span className="under-construction-tooltip" role="status">Under Construction</span></span><button className={page === "upload" ? "nav-link active" : "nav-link"} onClick={() => setPage("upload")}>Upload</button></nav></header>
    {page === "browse" && <main>
      <section className="browse-hero"><h1>Find the question papers you need</h1><p>Papers shared by Dayananda Sagar University students. Search,<br />preview and download, no login needed.</p><form className="search-box" onSubmit={handleSearchSubmit}><Search size={21} /><input value={search} onChange={handleSearchChange} placeholder="Search by subject name or code" /><button type="submit">Search</button></form></section>
      <section className="library"><div className="paper-search-title"><div><h2>Search papers</h2><p>Filter by branch, year, semester, exam year, or paper type.</p></div><span>Use the search bar above for subject name, code, year, or branch.</span></div><div className="filter-panel"><SelectField label="Branch" value={filters.branch} onChange={setFilter("branch")}><option value="">All branches</option>{branches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}</SelectField><SelectField label="Year" value={filters.year} onChange={setFilter("year")}><option value="">All years</option>{years.map((y) => <option key={y.value} value={y.value}>{y.label}</option>)}</SelectField><SelectField label="Semester" value={filters.semester} onChange={setFilter("semester")}><option value="">All semesters</option>{semesters.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField><SelectField label="Exam Year" value={filters.examYear} onChange={setFilter("examYear")}><option value="">All exam years</option>{examYears.map((ey) => <option key={ey} value={ey}>{ey}</option>)}</SelectField><SelectField label="Paper type" value={filters.type} onChange={setFilter("type")}><option value="">All types</option><option>Mid Semester</option><option>End Semester</option></SelectField><button className="outline-button reset" onClick={resetFilters}>Reset</button></div>
        {catalogNotice && <p className="catalog-notice" role="status">{catalogNotice}</p>}
        <div className="section-heading" ref={resultsHeadingRef} tabIndex={-1}><h2>Latest papers</h2><span>{loaded ? `Showing ${displayedPapers.length} papers` : "Loading papers..."}</span></div><div className="paper-grid">{displayedPapers.slice(0, visibleCount).map((paper, index) => {
          const { viewUrl, downloadUrl, downloadName } = getPaperLinks(paper);
          return <article className="paper-card" key={`${paper.id || paper.drive_file_id || paper.file_url || "paper"}-${paper.branch || "all"}-${index}`}><div className="card-top"><span className="code-pill">{paper.subject_code || "DSU"}</span><span>{paper.exam_year ? `${paper.exam_year} · ` : ""}{paper.exam_type}</span></div><h3>{paper.title}</h3><p>{paper.branch}<br />Semester {paper.semester || 1} · Year {Math.ceil((paper.semester || 1) / 2)}{paper.exam_year ? ` (${paper.exam_year})` : ""}</p><div className="card-actions">{viewUrl ? <><a className="outline-button" href={viewUrl} target="_blank" rel="noopener noreferrer">View</a><a className="primary-button" href={downloadUrl} target="_blank" rel="noopener noreferrer" download={downloadName}><Download size={17} />Download</a></> : <><button type="button" className="outline-button" disabled>View</button><button type="button" className="primary-button" disabled><Download size={17} />Download</button></>}</div></article>;
        })}</div>{visibleCount < displayedPapers.length && <div style={{ display: "flex", justifyContent: "center", marginTop: "32px", marginBottom: "20px" }}><button className="outline-button" style={{ padding: "12px 28px", fontSize: "15px", cursor: "pointer" }} onClick={() => setVisibleCount((prev) => prev + 36)}>Load more papers ({displayedPapers.length - visibleCount} remaining)</button></div>}{loaded && !displayedPapers.length && <p className="empty-state">No papers match those filters.</p>}</section>
    </main>}
    {page === "attendance" && <main>
      <AttendanceCalculator papers={papers} branches={branches} semesters={semesters} />
    </main>}
    {page === "upload" && <main className="upload-page"><section className="upload-heading"><h1>Share a question paper</h1><p>Help your juniors and classmates. Add the details you know and attach a paper.</p></section><section className="upload-layout"><form className="upload-form" onSubmit={submitUpload}><div className="form-grid"><SelectField label="Branch" value={form.branch} onChange={setFormField("branch")}><option value="">Select branch</option><option value="All branches">All branches</option>{branches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}</SelectField><SelectField label="Semester" value={form.semester} onChange={setFormField("semester")}><option value="">Select semester</option>{semesters.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField><SelectField label="Exam Year" value={form.examYear} onChange={setFormField("examYear")}><option value="">Select exam year</option>{examYears.map((ey) => <option key={ey} value={ey}>{ey}</option>)}</SelectField><label className="field"><span>Subject name</span><input value={form.subject} onChange={setFormField("subject")} placeholder="e.g. Data Structures" /></label><label className="field"><span>Subject code <small>(optional)</small></span><input value={form.code} onChange={setFormField("code")} placeholder="e.g. CS201" /></label><SelectField label="Paper type" value={form.type} onChange={setFormField("type")}><option value="">Select type</option><option>Mid Semester</option><option>End Semester</option></SelectField></div><div className="upload-choices"><label className="drop-zone"><input ref={fileInputRef} type="file" accept=".pdf,.png,application/pdf,image/png" onChange={(event) => selectFiles(event.target.files, "file")} /><FileUp size={36} /><strong>{fileName || "Choose a PDF or PNG"}</strong><span>PDF or PNG, up to 10 MB</span><em>Choose file</em></label><label className="folder-zone"><input ref={folderInputRef} type="file" webkitdirectory="" directory="" multiple onChange={(event) => selectFiles(event.target.files, "folder")} /><FolderUp size={28} /><span>Upload a folder</span><small>Choose a folder with papers</small></label></div>{uploadStatus && <p className={`upload-status ${uploadStatus.type}`} role={uploadStatus.type === "error" ? "alert" : "status"}>{uploadStatus.message}</p>}<button className="primary-button upload-submit" type="submit" disabled={isUploading}>{isUploading ? "Uploading..." : <><Upload size={18} />Upload paper</>}</button></form><aside className="upload-side"><div className="info-card"><h2>Before you upload</h2>{["Use a clear, readable scan", "Subject code is optional", "PDF, PNG, or one paper folder", "Files are sent directly to DSU Paper Hub storage"].map((item) => <p key={item}><Check size={18} />{item}</p>)}</div><div className="sign-in-card"><h2>Public uploads</h2><p>You can upload without signing in. Please share only genuine question papers.</p></div></aside></section></main>}
    <footer>Made by DSU students, for DSU students. Not an official university website. · <a href="https://github.com/eshanthotad-datascience" target="_blank" rel="noreferrer" style={{ color: "inherit", fontWeight: 600 }}>GitHub</a></footer>
  </div>;
}
