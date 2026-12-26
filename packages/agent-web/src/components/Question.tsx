import { useState } from "react"
import type { FormInfo, SessionMessageAssistantTool } from "@opencode/client"
import { client, errorText } from "../api"
import { answerOf, initial, type Draft, type InputField } from "../forms"

const titles: Record<string, string> = { Questions: "질문에 답해 주세요", "Web Search": "웹 검색을 허용할까요?" }

/** A question the agent waits for. The run stands still until it is answered or skipped. */
export function QuestionCard({ form, directory }: { form: FormInfo; directory?: string }) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const { shown, answer, complete } = answerOf(form.fields, drafts, opened)

  // A server that only wants the user to go to an address, such as the connection gateway for an approval. It learns the
  // outcome there, so going there is the answer; one with an elicitation ID tells by itself when it is done.
  const visit =
    form.metadata?.kind === "mcp-elicitation" &&
    form.metadata.elicitationID === undefined &&
    form.fields.length === 1 &&
    form.fields[0]!.type === "external"

  // A connected MCP server's question belongs to a folder instead of a session.
  const options =
    form.sessionID === "global" && directory
      ? { headers: { "x-opencode-directory": encodeURIComponent(directory) } }
      : undefined

  async function settle(run: () => Promise<unknown>) {
    setPending(true)
    setError(undefined)
    try {
      await run()
    } catch (err) {
      setError(errorText(err))
      setPending(false)
    }
  }

  return (
    <form
      className="permission question"
      aria-label="에이전트의 질문"
      onSubmit={(e) => {
        e.preventDefault()
        if (complete) void settle(() => client.session.form.reply({ sessionID: form.sessionID, formID: form.id, answer }, options))
      }}
    >
      <div className="permission-title">{visit ? "확인이 필요해요" : (titles[form.title] ?? form.title)}</div>
      {shown.map((field) =>
        field.type === "external" ? (
          <div key={field.key} className="question-field">
            <p>{visit ? String(form.metadata?.message ?? "") : (field.description ?? field.title)}</p>
            {/^https?:\/\//.test(field.url) ? (
              <a
                className="btn ghost question-link"
                href={field.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  setOpened(new Set(opened).add(field.key))
                  if (visit)
                    void settle(() =>
                      client.session.form.reply(
                        { sessionID: form.sessionID, formID: form.id, answer: { [field.key]: true } },
                        options,
                      ),
                    )
                }}
              >
                {new URL(field.url).hostname}
                {visit ? "에서 확인하기" : " 열기"}
              </a>
            ) : null}
          </div>
        ) : (
          <FieldInput
            key={field.key}
            field={field}
            draft={drafts[field.key] ?? initial(field)}
            onChange={(draft) => setDrafts({ ...drafts, [field.key]: draft })}
          />
        ),
      )}
      {error ? <div className="error-box">{error}</div> : null}
      <div className="permission-actions">
        <button
          type="button"
          className="btn ghost"
          disabled={pending}
          onClick={() => void settle(() => client.session.form.cancel({ sessionID: form.sessionID, formID: form.id }, options))}
        >
          건너뛰기
        </button>
        {visit ? null : (
          <button type="submit" className="btn primary" disabled={pending || !complete}>
            답변 보내기
          </button>
        )}
      </div>
    </form>
  )
}

function FieldInput({ field, draft, onChange }: { field: InputField; draft: Draft; onChange: (draft: Draft) => void }) {
  const many = field.type === "multiselect"
  const options =
    field.type === "boolean"
      ? [
          { value: "true", label: "예", description: undefined },
          { value: "false", label: "아니요", description: undefined },
        ]
      : "options" in field
        ? (field.options ?? [])
        : []
  const typing = field.type !== "boolean" && (options.length === 0 || ("custom" in field && field.custom))
  const name = field.description ?? field.title ?? field.key
  return (
    <fieldset className="question-field">
      <legend>
        {field.title && field.description ? <small>{field.title}</small> : null}
        {name}
        {many ? <em>여러 개 선택할 수 있어요</em> : null}
      </legend>
      {options.map((option) => {
        const on = draft.picked.includes(option.value) && (many || !draft.typed.trim())
        return (
          <label key={option.value} className={`question-option${on ? " on" : ""}`}>
            <input
              type={many ? "checkbox" : "radio"}
              name={field.key}
              checked={on}
              onChange={() =>
                onChange(
                  many
                    ? { ...draft, picked: on ? draft.picked.filter((v) => v !== option.value) : [...draft.picked, option.value] }
                    : { picked: [option.value], typed: "" },
                )
              }
            />
            <span>
              {option.label}
              {option.description ? <small>{option.description}</small> : null}
            </span>
          </label>
        )
      })}
      {typing ? (
        <input
          className="question-text"
          type={field.type === "number" || field.type === "integer" ? "number" : "text"}
          step={field.type === "integer" ? 1 : "any"}
          value={draft.typed}
          aria-label={options.length ? `${name}: 직접 입력` : name}
          placeholder={options.length ? "직접 입력" : ("placeholder" in field && field.placeholder) || "답변 입력"}
          onChange={(e) => onChange({ ...draft, typed: e.target.value })}
        />
      ) : null}
    </fieldset>
  )
}

/** A question that was answered, kept in the thread since it explains what the agent did next. */
export function AnsweredQuestion({ tool }: { tool: SessionMessageAssistantTool }) {
  if (tool.state.status !== "completed") return null
  const questions = tool.state.input.questions
  const answers = tool.state.metadata?.answers
  if (!Array.isArray(questions) || !Array.isArray(answers)) return null
  return (
    <dl className="answered">
      {questions.map((question, i) => {
        const answer: unknown = answers[i]
        return (
          <div key={i}>
            <dt>{String(Object(question).question ?? "")}</dt>
            <dd>{Array.isArray(answer) && answer.length ? answer.join(", ") : "답하지 않음"}</dd>
          </div>
        )
      })}
    </dl>
  )
}
