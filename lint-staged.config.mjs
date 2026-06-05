// Pre-commit checks, scoped to staged files for a fast feedback loop.
// The heavy gates (full jest suite, dual-target build, Semgrep, gitleaks)
// still run in CI — this hook just catches lint/type errors before they
// reach a push. See CLAUDE.md "Development Guidelines".
export default {
  // Lint + autofix only the staged TS/TSX files.
  "*.{ts,tsx}": ["eslint --fix"],
  // A single project-wide type-check whenever any TS file is staged. tsc
  // ignores its tsconfig when handed individual filenames, so we run the
  // whole-project check and ignore lint-staged's appended file list.
  "*.{ts,tsx,mts}": () => "tsc --noEmit",
};
