import * as z from "zod";

const relativePath = z.string().min(1).max(240).refine(value =>
  !/[\\:*?<>|]/.test(value) && !value.startsWith("/")
  && !value.split("/").some(part => part === ".." || part === "." || part === ""),
"Expected a project-relative file, without wildcards or traversal");
export const DesignContractSchema = z.object({
  version: z.literal("0.1"),
  gameId: z.string().min(1).max(80),
  target: z.enum(["real-game", "test-fixture"]),
  intentStatus: z.enum(["needs-user-confirmation", "user-approved"]),
  desiredExperience: z.string().min(1).max(2000),
  forbiddenChanges: z.array(z.string().min(1).max(500)).max(30),
  preserve: z.array(z.string().min(1).max(500)).min(1).max(30),
  references: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,80}$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    description: z.string().min(1).max(500),
  }).strict()).max(10),
  changeBudget: z.object({
    allowedFiles: z.array(relativePath).min(1).max(30),
    maxFiles: z.number().int().min(1).max(30),
    maxChangedLines: z.number().int().min(1).max(2000),
    protectedFiles: z.array(relativePath).max(100),
    requiredChecks: z.array(z.string().regex(/^[\w.:-]{1,120}$/)).min(1).max(50),
  }).strict(),
}).strict().superRefine((contract, ctx) => {
  for (const name of contract.changeBudget.allowedFiles) {
    if (contract.changeBudget.protectedFiles.includes(name)) ctx.addIssue({
      code: "custom", message: "Allowed and protected files overlap", path: ["changeBudget"],
    });
  }
  if (new Set(contract.references.map(ref => ref.id)).size !== contract.references.length) {
    ctx.addIssue({ code: "custom", message: "Duplicate reference id", path: ["references"] });
  }
});
export type DesignContract = z.infer<typeof DesignContractSchema>;
