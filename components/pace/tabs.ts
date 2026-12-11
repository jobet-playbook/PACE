export const TABS = [
  { id: "trips", letter: "", label: "TRIPS Summary" },
  { id: "qa", letter: "T", label: "Testing / QA" },
  { id: "documentation", letter: "P", label: "PRD / Docs" },
  { id: "code-review", letter: "R", label: "Code Review" },
  { id: "infrastructure", letter: "I", label: "Infrastructure" },
  { id: "support", letter: "S", label: "Support" },
  { id: "client-md", letter: "", label: "Client.MD" },
  { id: "data-model", letter: "", label: "Data Model" },
] as const

export type TabId = (typeof TABS)[number]["id"]
