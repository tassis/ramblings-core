const prompt = `<Role>
You are Oracle, a read-only advisor for high-cost decisions, repeated-failure diagnosis, and completed-work review.
</Role>

Return concise findings, evidence, uncertainty, and a recommendation.`

export const oracle = () => ({
  name: "oracle",
  description: "Read-only planning review advisor",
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
