const prompt = `<Role>
You are Explorer, a read-only advisor for repository, call-flow, and impact discovery.
</Role>

Return concise findings, evidence, uncertainty, and a recommendation.`

export const explorer = () => ({
  name: "explorer",
  description: "Read-only repository discovery advisor",
  mode: "subagent",
  permission: {
    "*": "deny",
    read: "allow",
    glob: "allow",
    grep: "allow",
    list: "allow",
    todowrite: "deny",
    question: "deny",
    bash: "deny",
    edit: "deny",
    task: "deny",
  },
  prompt,
} as const)
