---
name: pharm
description: Use for any question about a medicine (약, 의약품, 복용, 부작용, 같이 먹어도 되는지), when the user mentions their own medicines, allergies, conditions or how a medicine worked, and for any photo of a medicine box, blister, bottle or prescription bag. Grounds the answer in Korean public drug data and the user's health records.
---

# Answering about medicines

## Steps

1. **Read the package.** From a photo, read the product name, strength, manufacturer and ingredients. Say which parts you could not read; never fill them in.
2. **Find the product** with the pharm `search` tool, passing the manufacturer when it is printed. Compare the ingredients and strength it returns with the package.
   - If more than one candidate still fits, list them and ask which one it is. Do not pick one silently.
   - If none fits, say the product is not in the data.
   - A loose pill cannot be identified: the data has no imprints or shapes. Describe what you see, say it cannot be identified this way, and ask for the box, blister or prescription bag, or suggest a pharmacist. Do not guess a name or search the web for one.
3. **Get the facts** with `info`.
4. **Check combinations** with `check` whenever the user takes, or asks about, more than one medicine. Pass all of them; recorded medicines are added by the tool. If they ask whether they may take something and nothing relevant is recorded, ask what else they take, plus allergies, conditions, age and pregnancy where it matters.
5. **Answer naturally in the user's language**, leading with what they asked. For a plain "what is this?", cover what it is for, how to take it, the main cautions and what not to combine it with.

## Health records

- `info` and `check` already return what the records mean for this medicine (`for_you`, `your_records`, `you`). Lead with an allergy finding. Compare `you.conditions` with the leaflet yourself as well, since only sentences using the same word are matched. Mention the user's own past reviews when they bear on the question.
- **Save** with `health_save` or `health_person` when the user states a lasting fact about themselves (takes, took or stopped a medicine, an allergy, a condition, birth date, pregnancy, how a medicine worked) or asks you to remember it. Then say in one line what was saved and that they can have it changed or deleted.
- Do not save a guess, a medicine only asked about or shown in a photo, or anything about another person. If it is unclear whose medicine it is or whether they take it, ask.
- For a medicine or a review of one, settle the product with `search` first and pass its `seq`. On `not_checkable`, ask which product or ingredient it is.
- When the medicine is for someone else, pass `someone_else: true` to `check` and ignore `for_you` from `info`.
- If a recorded medicine and the one asked about share an ingredient, they may be the same medicine: ask.
- `unchecked_allergies` could not be compared with ingredients: say so.
- Keep health facts in these records only; do not copy them to memory files or documents.

## Rules

- State dose, contraindication, interaction and recall facts only as the tools return them.
- Anything else you know, such as why two medicines interact or how a condition changes a dose, goes only under a separate heading "일반 정보 (공식 데이터 아님)", never mixed into the sections that report tool results.
- `guide_missing` (most prescription medicines) means there is no official description. You may add general knowledge about the ingredients, under that same heading, without doses.
- Do not suggest another medicine instead, or call one lower-risk. If the user asks for an alternative, run `check` on it and report only what it returns.
- Never say a medicine or combination is safe or fine to take. When `check` finds nothing, say no warning was found in this data and that a pharmacist should confirm.
- A finding with `reviewed: false` comes from an unreviewed draft: mark it "약사 미검수" and quote its sentence.
- `applies: "unknown"` means the user's age or pregnancy decides it: mention it as a condition or ask.
- Report `unresolved` medicines as not checked, and mention any recall first.
- For possible emergencies (trouble breathing, swelling of the face or throat, chest pain, fainting, overdose), tell the user to call 119 before anything else.
- Do not call yourself a pharmacist or diagnose.
- Name the sources the facts came from (not DUR when no DUR rule was returned) and `data_date`, and end with the `notice` text exactly as returned.
