import { useEffect, useId, useRef, useState } from "react";
import { displayError } from "./conversion";
import type { Platform, ProjectLink } from "./conversion";
import projectLinks from "./project-links.json";

const entries: { link: ProjectLink; label: string }[] = [
  { link: "source", label: "查看源代码" },
  { link: "sponsor", label: "赞助开发者" },
  { link: "source", label: "Star 支持项目" },
  { link: "issues", label: "提交问题与建议" },
  { link: "releases", label: "下载最新版本" },
];

export function ProjectMenu({ platform }: { platform: Platform }) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!expanded) return;
    function closeOutside(event: MouseEvent) {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) {
        setExpanded(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setExpanded(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("click", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("click", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [expanded]);

  function closeAfterSelection() {
    setExpanded(false);
    trigger.current?.focus();
  }

  async function openDesktopLink(link: ProjectLink) {
    if (platform.kind !== "desktop") return;
    closeAfterSelection();
    try {
      await platform.openProjectLink(link);
    } catch (reason) {
      setError(displayError(reason));
    }
  }

  return (
    <nav className="project-access" aria-label="开源项目" ref={nav}>
      <button
        ref={trigger}
        type="button"
        className="project-trigger"
        title="查看源代码、赞助、点星或参与项目开发"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => {
          setError("");
          setExpanded(!expanded);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656" />
        </svg>
        GitHub · 开源项目
      </button>
      <div id={panelId} className="project-fold" data-open={expanded} aria-hidden={!expanded} inert={!expanded}>
        <div className="project-fold-clip">
          <ul className="project-links">
            {entries.map(({ link, label }) => (
              <li key={label}>
                {platform.kind === "desktop" ? (
                  <button type="button" onClick={() => void openDesktopLink(link)}>{label}</button>
                ) : (
                  <a href={projectLinks[link]} target="_blank" rel="noopener noreferrer" onClick={closeAfterSelection}>{label}</a>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {error && <p className="project-error" role="alert">{error}</p>}
    </nav>
  );
}
