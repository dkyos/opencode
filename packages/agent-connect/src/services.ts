/** The services a click connects: their addresses, what is asked for, and the OAuth apps the operator registered. */

export type Service = {
  /** Also the name of the connection, so in front of its tools. */
  id: string
  title: string
  about: string
  url: string
  /** Where people sign in. The browser goes on there by itself; anywhere else they see the address first. */
  signIn?: string
  scope?: string
  readOnly: boolean
  /** Tools that were looked at and only read. They work right after the sign-in, the others once the user confirms them. */
  reads: string[]
  /** For servers that register no apps by themselves. Its secret goes to this issuer only. */
  client?: { client_id: string; client_secret: string; issuer: string }
  /** Needs an app the operator has not registered. */
  missing: boolean
}

const google = (names: string[]) => names.map((name) => `https://www.googleapis.com/auth/${name}`).join(" ")

export function servicesOf(options: { google?: { id: string; secret: string }; openwiki?: string }): Service[] {
  const app = {
    signIn: "accounts.google.com",
    readOnly: true,
    missing: !options.google,
    ...(options.google
      ? {
          client: {
            client_id: options.google.id,
            client_secret: options.google.secret,
            issuer: "https://accounts.google.com",
          },
        }
      : {}),
  }
  const own = { readOnly: false, reads: [], missing: false }
  return [
    {
      ...app,
      id: "google-calendar",
      title: "Google 캘린더",
      about: "일정과 빈 시간을 봐요.",
      url: "https://calendarmcp.googleapis.com/mcp/v1",
      scope: google(["calendar.calendarlist.readonly", "calendar.events.readonly", "calendar.events.freebusy"]),
      reads: ["list_calendars", "list_events", "get_event", "search_events", "suggest_time"],
    },
    {
      ...app,
      id: "google-drive",
      title: "Google 드라이브",
      about: "파일을 찾고 내용을 읽어요.",
      url: "https://drivemcp.googleapis.com/mcp/v1",
      scope: google(["drive.readonly"]),
      reads: [
        "search_files",
        "list_recent_files",
        "list_shared_drives",
        "list_file_revisions",
        "get_file_metadata",
        "get_file_permissions",
        "get_shared_drive_metadata",
        "read_file_content",
        "download_file_content",
      ],
    },
    {
      ...own,
      id: "notion",
      title: "Notion",
      about: "페이지와 데이터베이스를 찾고 써요.",
      url: "https://mcp.notion.com/mcp",
      signIn: "mcp.notion.com",
    },
    {
      ...own,
      id: "linear",
      title: "Linear",
      about: "이슈와 프로젝트를 찾고 써요.",
      url: "https://mcp.linear.app/mcp",
      signIn: "mcp.linear.app",
    },
    {
      ...own,
      id: "atlassian",
      title: "Atlassian",
      about: "Jira 이슈와 Confluence 문서를 찾고 써요.",
      url: "https://mcp.atlassian.com/v1/mcp",
      signIn: "mcp.atlassian.com",
    },
    // The operator's own server: where it sends people is as good as its address.
    ...(options.openwiki
      ? [{ ...own, id: "openwiki", title: "OpenWiki", about: "팀 위키를 찾고 써요.", url: options.openwiki }]
      : []),
  ]
}

/**
 * Google gives a refresh token only when asked with a parameter of its own, and again only when the user agrees again.
 * Without one the sign-in ends after an hour.
 */
export function lasting(url: URL) {
  if (url.hostname !== "accounts.google.com") return url
  const asked = new URL(url)
  asked.searchParams.set("access_type", "offline")
  asked.searchParams.set("prompt", "consent")
  return asked
}
