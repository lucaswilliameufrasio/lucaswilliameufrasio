// Everything the profile README says, in one place. scripts/render.ts turns it
// into README.md and the cards under assets/. Edit this file, not README.md.

export type Project = {
  name: string;
  // Where the card links to: the repository, or the live app when there is no public repository.
  href: string;
  // "owner/name" of a public repository, for the language, release and last-push line.
  repo?: string;
  description: string;
};

export type ProfileLink = { label: string; value: string; href: string };

export const profile = {
  name: "Lucas Eufrasio",
  login: "lucaswilliameufrasio",
  intro: [
    "SRE at Grupo JCPM. I build the boring parts until they're interesting:",
    "release pipelines, observability, and the tools nobody else wants to maintain.",
  ],
};

export const shipping: Project[] = [
  {
    name: "acari",
    href: "https://github.com/lucaswilliameufrasio/acari",
    repo: "lucaswilliameufrasio/acari",
    description:
      "macOS/Linux disk cleaner in Rust. Parallel traversal, non-blocking TUI, cargo-dist releases, ADRs and a security glossary included.",
  },
  {
    name: "cururu",
    href: "https://github.com/lucaswilliameufrasio/cururu",
    repo: "lucaswilliameufrasio/cururu",
    description: "Stateless LLM PR-review bot for GitHub Actions. It reviews its own PRs. 63 tests green.",
  },
  {
    name: "jira-mcp",
    href: "https://github.com/lucaswilliameufrasio/jira-mcp",
    repo: "lucaswilliameufrasio/jira-mcp",
    description:
      "Production-ready Model Context Protocol server for Jira Cloud and Data Center. Go binary with local stdio, self-hosted HTTP/OAuth, contract tests, pinned CI, and releases for Linux, macOS, and Windows.",
  },
  {
    name: "share-secrets",
    href: "https://github.com/lucaswilliameufrasio/share-secrets",
    repo: "lucaswilliameufrasio/share-secrets",
    description:
      "Experimental, self-hosted single-use secret sharing for when corporate mail filters block password-manager invites. Secrets are encrypted in the browser and stored temporarily in memory.",
  },
  {
    name: "pgbouncer-docker",
    href: "https://github.com/lucaswilliameufrasio/pgbouncer-docker",
    repo: "lucaswilliameufrasio/pgbouncer-docker",
    description:
      "Maintained PgBouncer images (Debian/Alpine) since bitnami discontinued theirs. Smoke-tested in CI, actions pinned by digest.",
  },
  {
    name: "disposable-domain-verifier",
    href: "https://github.com/lucaswilliameufrasio/disposable-domain-verifier",
    repo: "lucaswilliameufrasio/disposable-domain-verifier",
    description:
      "Disposable-email detector, live at disposable-domain-verifier.lucaswilliameufrasio.com with a daily self-updating blocklist.",
  },
  {
    name: "mobile-release",
    href: "https://github.com/lucaswilliameufrasio/mobile-release",
    repo: "lucaswilliameufrasio/mobile-release",
    description:
      "Go CLI + shared Fastlane lanes to release Expo, Flutter and KMP apps. Secrets materialized as files, never printed.",
  },
  {
    name: "racha-conta",
    href: "https://racha-conta.lucaswilliameufrasio.com/",
    description:
      "Splits the delivery bill without the fight. Type in the receipt items, tag who consumed what, and share the result via a link that carries the data itself — nothing is sent to servers.",
  },
  {
    name: "tucupi",
    href: "https://github.com/lucaswilliameufrasio/tucupi",
    repo: "lucaswilliameufrasio/tucupi",
    description:
      "Concurrent dependency checker and upgrader with built-in security auditing. Rust TUI across 11 ecosystems (cargo, npm, go, mise, homebrew, pacman...), CVE scanning via OSV.dev/NVD, policy gates, rollback, and secrets in the OS keychain.",
  },
  {
    name: "guajara",
    href: "https://github.com/lucaswilliameufrasio/guajara",
    repo: "lucaswilliameufrasio/guajara",
    description:
      "Rust CLI + guided TUI to manage ~/.ssh/config and /etc/hosts. Lossless editing, diff preview before every write, atomic saves, and SSH port-forward tracking with live tunnel status.",
  },
  {
    name: "cais",
    href: "https://github.com/lucaswilliameufrasio/cais",
    repo: "lucaswilliameufrasio/cais",
    description:
      "Rust TUI and web interface for provisioning, migrating, backing up, and restoring PostgreSQL databases, with encrypted local secret storage.",
  },
];

export const links: ProfileLink[] = [
  { label: "Portfolio", value: "lucaswilliameufrasio.com", href: "https://lucaswilliameufrasio.com" },
  { label: "All projects", value: "lucaswilliameufrasio.com/projects", href: "https://lucaswilliameufrasio.com/projects" },
  { label: "Work account", value: "@lucas-eufrasio-jcpm", href: "https://github.com/lucas-eufrasio-jcpm" },
  { label: "LinkedIn", value: "in/lucaswilliameufrasio", href: "https://linkedin.com/in/lucaswilliameufrasio/" },
  { label: "X", value: "@lucaswilliameu", href: "https://x.com/lucaswilliameu" },
];

// The visit counter runs on an API I wrote; it stays a live badge, restyled to match the cards.
export const visitCounter = {
  note: "The visit counter above runs on an API I wrote.",
  badge:
    "https://the-counter.lucaswilliameufrasio.com/v1/badges/perfil-visitas?label=Visitas%20ao%20perfil&color=%23f26b38&style=flat-square",
};
