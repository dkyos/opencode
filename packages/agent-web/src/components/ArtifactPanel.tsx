import { useEffect, useMemo, useRef, useState } from "react"
import type { FileSystemEntry } from "@opencode/client"
import { client, errorText } from "../api"
import { basename, downloadArtifact, kindOf, languageOf, previewable, type Artifact, type ArtifactGroup } from "../artifacts"
import { codeHtml, useRich } from "../rich"
import { Markdown } from "./Markdown"

type Props = {
  artifact?: Artifact
  /** The session's working directory: file paths are relative to it. */
  directory?: string
  /** Opens an artifact, or the workspace file list when called without one. */
  onOpen: (artifact?: Artifact) => void
  onClose: () => void
  /** Artifacts in this conversation, listed above the files. */
  groups: ArtifactGroup[]
  /** Version picker for the open artifact, when it has more than one version. */
  version?: { index: number; count: number; pick: (index: number) => void }
}

const decoder = new TextDecoder()

/** Reads a workspace file; text comes back as a string, images as an object URL. */
function useFile(artifact?: Artifact, directory?: string) {
  const [state, setState] = useState<{ text?: string; bytes?: Uint8Array; url?: string; error?: string; loading: boolean }>({
    loading: false,
  })
  useEffect(() => {
    if (!artifact?.path || artifact.content !== undefined) {
      setState({ loading: false })
      return
    }
    let url: string | undefined
    let cancelled = false
    setState({ loading: true })
    client.file
      .read({ path: artifact.path, location: directory ? { directory } : undefined })
      .then((bytes) => {
        if (cancelled) return
        if (kindOf(artifact) === "image") {
          url = URL.createObjectURL(new Blob([bytes as BlobPart]))
          setState({ bytes, url, loading: false })
        } else setState({ bytes, text: decoder.decode(bytes), loading: false })
      })
      .catch((err) => !cancelled && setState({ error: errorText(err), loading: false }))
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  // Not the object: it is a new one whenever the conversation changes, with every piece of a streamed reply.
  }, [artifact?.id, artifact?.path, artifact?.language, artifact?.content === undefined, directory])
  return state
}

/** Renders HTML in a sandboxed frame with its own permissive CSP (/sandbox): no access to this page or its API. */
function HtmlPreview({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source === frame.current?.contentWindow && (e.data as { ready?: boolean })?.ready)
        frame.current?.contentWindow?.postMessage({ html }, "*")
    }
    window.addEventListener("message", onMessage)
    return () => window.removeEventListener("message", onMessage)
  }, [html])
  return (
    <iframe
      key={html}
      ref={frame}
      className="artifact-frame"
      src="/sandbox"
      sandbox="allow-scripts allow-popups allow-forms allow-modals"
      title="미리보기"
    />
  )
}

function Source({ text, language }: { text: string; language: string }) {
  const rich = useRich()
  const html = useMemo(() => codeHtml(text, language), [text, language, rich])
  return (
    <pre className="artifact-code">
      {/* Escaped by codeHtml; the spans carry nothing but colors. */}
      {html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}
    </pre>
  )
}

function FileBrowser({ directory, onOpen }: { directory?: string; onOpen: (artifact: Artifact) => void }) {
  const [path, setPath] = useState("")
  const [entries, setEntries] = useState<FileSystemEntry[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    setEntries(undefined)
    setError(undefined)
    client.file
      .list({ path: path || undefined, location: directory ? { directory } : undefined })
      .then((result) =>
        setEntries(
          [...result.data].sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === "directory" ? -1 : 1)),
        ),
      )
      .catch((err) => setError(errorText(err)))
  }, [path, directory])
  const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""
  return (
    <div className="files">
      <div className="files-path">
        <button className="link" onClick={() => setPath("")}>
          작업 폴더
        </button>
        {path
          .split("/")
          .filter(Boolean)
          .map((part, i, all) => (
            <span key={i}>
              {" / "}
              <button className="link" onClick={() => setPath(all.slice(0, i + 1).join("/"))}>
                {part}
              </button>
            </span>
          ))}
      </div>
      {error ? <div className="error-box">{error}</div> : null}
      {!entries && !error ? <div className="files-empty">불러오는 중…</div> : null}
      {entries?.length === 0 ? <div className="files-empty">파일이 없습니다</div> : null}
      <ul className="files-list">
        {path ? (
          <li>
            <button onClick={() => setPath(parent)}>
              <span className="file-icon">↩</span> ..
            </button>
          </li>
        ) : null}
        {entries?.map((entry) => (
          <li key={entry.path}>
            <button
              onClick={() =>
                entry.type === "directory"
                  ? setPath(entry.path)
                  : onOpen({ id: `file:${entry.path}`, title: basename(entry.path), path: entry.path, language: languageOf(entry.path) })
              }
            >
              <span className="file-icon">{entry.type === "directory" ? "📁" : "📄"}</span>
              {basename(entry.path)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function ArtifactPanel({ artifact, directory, onOpen, onClose, groups, version }: Props) {
  const file = useFile(artifact, directory)
  const canPreview = artifact ? previewable(artifact) : false
  const [tab, setTab] = useState<"preview" | "code">("preview")
  useEffect(() => setTab(canPreview ? "preview" : "code"), [artifact?.id, canPreview])

  const text = artifact?.content ?? file.text
  const kind = artifact ? kindOf(artifact) : "code"
  const svgUrl = useMemo(
    () => (kind === "svg" && text ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` : undefined),
    [kind, text],
  )

  return (
    <aside className="artifact-panel">
      <header className="artifact-head">
        {artifact ? (
          <button className="icon-btn" onClick={() => onOpen()} title="파일 목록" aria-label="파일 목록">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
              <path d="M10 3L5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        ) : null}
        <div className="artifact-title">
          <span>{artifact ? artifact.title : "아티팩트"}</span>
          {artifact ? <small>{artifact.path ?? artifact.language}</small> : null}
        </div>
        {artifact && version && version.count > 1 ? (
          <select
            className="version-select"
            value={version.index}
            onChange={(e) => version.pick(Number(e.target.value))}
            title="버전"
            aria-label="버전"
          >
            {Array.from({ length: version.count }, (_, i) => (
              <option key={i} value={i}>
                {`버전 ${i + 1}${i === version.count - 1 ? " (최신)" : ""}`}
              </option>
            ))}
          </select>
        ) : null}
        {artifact && canPreview ? (
          <div className="segmented">
            <button className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>
              미리보기
            </button>
            <button className={tab === "code" ? "on" : ""} onClick={() => setTab("code")}>
              코드
            </button>
          </div>
        ) : null}
        {artifact && (text !== undefined || file.bytes) ? (
          <>
            {text !== undefined ? (
              <button className="icon-btn" title="복사" aria-label="복사" onClick={() => void navigator.clipboard.writeText(text)}>
                <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden>
                  <rect x="5" y="5" width="8.5" height="8.5" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M10.5 3.5A1.5 1.5 0 009 2.5H4A1.5 1.5 0 002.5 4v5A1.5 1.5 0 003.5 10.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              </button>
            ) : null}
            <button
              className="icon-btn"
              title="다운로드"
              aria-label="다운로드"
              onClick={() => downloadArtifact(artifact, file.bytes ?? text ?? "")}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
                <path d="M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </>
        ) : null}
        <button className="icon-btn" onClick={onClose} title="닫기" aria-label="닫기">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="artifact-body">
        {!artifact && groups.length ? (
          <section className="files">
            <div className="files-path">이 대화의 아티팩트</div>
            <ul className="files-list">
              {groups.map((group) => (
                <li key={group.key}>
                  <button onClick={() => onOpen(group.versions[group.versions.length - 1])}>
                    <span className="file-icon">{group.key.startsWith("file:") ? "📄" : "◧"}</span>
                    <span className="artifact-item">
                      {group.title}
                      <small>
                        {group.language}
                        {group.versions.length > 1 ? ` · 버전 ${group.versions.length}개` : ""}
                      </small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {!artifact ? <FileBrowser directory={directory} onOpen={onOpen} /> : null}
        {artifact && file.loading ? <div className="files-empty">불러오는 중…</div> : null}
        {artifact && file.error ? <div className="error-box">{file.error}</div> : null}
        {artifact && tab === "preview" && kind === "html" && text !== undefined ? <HtmlPreview html={text} /> : null}
        {artifact && tab === "preview" && kind === "svg" && svgUrl ? (
          <div className="artifact-image">
            <img src={svgUrl} alt={artifact.title} />
          </div>
        ) : null}
        {artifact && tab === "preview" && kind === "markdown" && text !== undefined ? (
          <div className="artifact-doc">
            <Markdown text={text} />
          </div>
        ) : null}
        {artifact && kind === "image" && file.url ? (
          <div className="artifact-image">
            <img src={file.url} alt={artifact.title} />
          </div>
        ) : null}
        {artifact && tab === "code" && kind !== "image" && text !== undefined ? (
          <Source text={text} language={artifact.language} />
        ) : null}
      </div>
    </aside>
  )
}
