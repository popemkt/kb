# Field display's form axis — 2026-12-15

Screenshots for the PR that adds `sys.f.form`, the second display axis of a
field beside `sys.f.show` (DESIGN.md → Data model → field display; DESIGN-UI.md
→ Field values → a field's form). The fixture is an expense node with three
inline fields — amount (text), payer (ref) and stay (date) — one hidden field
(note, a chip) and an `expense` tag, captured by `inline-fields.e2e.ts` on the
render harness.

| What                                    | Picture                                    |
| --------------------------------------- | ------------------------------------------ |
| The node's line, desktop                | [image](inline-fields-desktop.png)         |
| The node's line, 390px pane             | [image](inline-fields-390.png)             |
| The field's settings: form beside show  | [image](field-settings-form.png)           |

The line is read-only: a press on a value opens the field as a row among the
rows, with the keyboard on the value, exactly as a hidden field's chip's press
does. The values cut short and wrap on a narrow pane, and nothing overflows.
The field's page draws `form` beside `show` — one option set each — so a
person picks how a field's row is drawn where show places one, and a seed
declares a form as it declares a show (`seededField`'s `form` option).
