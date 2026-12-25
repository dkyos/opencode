import { useState } from "react"
import type { SessionMessageAssistant } from "@opencode/client"
import { TIER_LABEL, useAuto } from "../auto"
import { duration } from "../turns"
import { Chevron, toolLabel } from "./Message"

/** Under a reply Auto worked on: the models it used, opening to one row per step. */
export function ModelTrail({ messages }: { messages: SessionMessageAssistant[] }) {
  const [open, setOpen] = useState(false)
  const auto = useAuto()
  const steps = messages.flatMap((message) => {
    const step = auto.steps[message.id]
    return step ? [{ message, ...step }] : []
  })
  if (!steps.length) return null
  const names = steps.map((step) => auto.name(step.message.model.id))
  const trail = names.filter((name, i) => name !== names[i - 1])
  return (
    <div className="trail">
      <button className="trail-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>Auto · {trail.length > 3 ? `${trail[0]} → … → ${trail.at(-1)}` : trail.join(" → ")}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <ol className="trail-steps">
          {steps.map(({ message, tier, reason }, i) => (
            <li key={message.id}>
              <span className={`trail-tier ${tier}`}>{TIER_LABEL[tier]}</span>
              <span>
                {names[i]}
                <small>{[reason, did(message), took(message), spent(message.cost)].filter(Boolean).join(" · ")}</small>
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}

function did(message: SessionMessageAssistant) {
  const tools = message.content.flatMap((part) => (part.type === "tool" ? [toolLabel(part.name)] : []))
  return [...new Set(tools)]
    .map((label) => {
      const count = tools.filter((tool) => tool === label).length
      return count > 1 ? `${label} ${count}회` : label
    })
    .join(", ")
}

const took = (message: SessionMessageAssistant) =>
  message.time.completed ? duration(message.time.completed - message.time.created) : "진행 중"

const spent = (cost?: number) => (cost ? (cost < 0.0001 ? "$0.0001 미만" : `$${cost.toFixed(4)}`) : "")
