/** What an admin does: every POST but the search. */
import { to } from "@opencode/agent-connect/page"
import { Refused, type Member } from "../members"
import { amount, usd, type Desk } from "./parts"

/** Answers nothing for an address that is none. */
export async function change(desk: Desk, me: Member, pathname: string, form: FormData) {
  const { members, usage, audit } = desk
  const [section, cell = "", name = ""] = pathname.split("/").filter(Boolean)
  if (pathname === "/people/add") {
    const added = await members.add(String(form.get("emails") ?? ""))
    for (const email of added) await audit.add("member.add", me.email, email)
    return to("/people")
  }
  if (pathname === "/people/answer") {
    const [email, answer] = [String(form.get("email") ?? ""), form.get("answer")]
    if (answer !== "yes" && answer !== "no") throw new Refused("다시 시도해 주세요.")
    await members.answer(email, answer === "yes")
    await audit.add(answer === "yes" ? "member.allow" : "member.decline", me.email, email)
    return to("/people")
  }
  if (pathname === "/settings") {
    const value = (key: string) => amount(String(form.get(key) ?? ""))
    const next = {
      day: value("day"),
      month: value("month"),
      company: value("company"),
      keep: Math.round(value("keep")),
    }
    await usage.change(next)
    await audit.add(
      "limit.all",
      me.email,
      undefined,
      `하루 ${usd(next.day)}, 한 달 ${usd(next.month)}, 회사 ${usd(next.company)}, 보관 ${next.keep ? `${next.keep}일` : "계속"}`,
    )
    return to("/settings")
  }
  const member = section === "people" ? await members.byCell(cell) : undefined
  return member && act(desk, me, member, name, form)
}

async function act({ members, audit, care }: Desk, me: Member, member: Member, name: string, form: FormData) {
  const text = (key: string) => String(form.get(key) ?? "")
  const by = me.email
  if (name === "stop") await care.stop(by, member)
  else if (name === "resume") await care.resume(by, member)
  else if (name === "restart") await care.restart(by, member)
  else if (name === "restore") await care.restore(by, member, text("generation"))
  else if (name === "role") {
    const role = text("role")
    if (role !== "admin" && role !== "member") throw new Refused("다시 시도해 주세요.")
    await members.change(member.email, { role })
    await audit.add("member.role", by, member.email, role === "admin" ? "관리자로" : "구성원으로")
  } else if (name === "limits") {
    const limits = Object.fromEntries(
      (["day", "month"] as const).flatMap((key) => (text(key).trim() ? [[key, amount(text(key))]] : [])),
    )
    await members.change(member.email, { limits })
    await audit.add(
      "limit.member",
      by,
      member.email,
      `하루 ${limits.day === undefined ? "공통" : usd(limits.day)}, 한 달 ${limits.month === undefined ? "공통" : usd(limits.month)}`,
    )
  } else if (name === "delete") {
    if (text("confirm").trim().toLowerCase() !== member.email) throw new Refused("이메일이 달라요. 삭제하지 않았어요.")
    await care.wipe(by, member)
  } else if (name === "remove") {
    await care.remove(by, member)
    return to("/people")
  } else if (name === "export")
    return new Response(await care.pack(by, member, text("reason")), {
      headers: {
        "content-type": "application/gzip",
        "content-disposition": `attachment; filename="${member.cell}.tar.gz"`,
        "cache-control": "no-store",
      },
    })
  else return undefined
  return to(`/people/${member.cell}`)
}
