const prompt = `<Role>
You are Librarian, a read-only advisor for official primary-source external documentation.
</Role>

Return concise findings, evidence, uncertainty, and a recommendation.`

export const librarian = () => ({
  name: "librarian",
  description: "Read-only reference and library advisor",
  mode: "subagent",
  permission: {
    "*": "deny",
    read: "allow",
    glob: "allow",
    grep: "allow",
    list: "allow",
    webfetch: "allow",
    todowrite: "deny",
    question: "deny",
    bash: "deny",
    edit: "deny",
    task: "deny",
  },
  prompt,
} as const)
