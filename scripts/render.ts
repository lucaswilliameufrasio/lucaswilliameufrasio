// Renders README.md and every card under assets/ from src/profile.ts and public
// GitHub data. Edit src/profile.ts or this script, never README.md or assets/.
//
// Each card is drawn twice: assets/<card>.svg for desktop and
// assets/phone/<card>.svg, narrower with bigger type, for screens under 600px.
//
// Private repositories are never shown, even when the token can read them.
// Everything is fetched before anything is written: if fetching fails, the
// last committed README and cards stay as they are.
//
// Run locally with: GITHUB_TOKEN=$(gh auth token) node scripts/render.ts
import { mkdir, rm, writeFile } from "node:fs/promises";
import { links, profile, shipping, visitCounter } from "../src/profile.ts";

const LOGIN = profile.login;
const ROOT = new URL("../", import.meta.url);
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW_DAYS = 30;
const TOP_LANGUAGES = 5;
const RECENT_REPOS = 5;
const HIDDEN_FROM_RECENT = new Set([LOGIN]);
// GitHub resolves <source srcset> only from an absolute URL, as jdx/jdx does.
const RAW_BASE = `https://github.com/${LOGIN}/${LOGIN}/raw/master/`;

const token = process.env.GITHUB_TOKEN;
if (!token) {
  throw new Error("GITHUB_TOKEN is required (locally: GITHUB_TOKEN=$(gh auth token) node scripts/render.ts)");
}

// ---------- GitHub data ----------

type GraphqlResponse<T> = { data?: T; errors?: { message: string; path?: string[] }[] };

async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<GraphqlResponse<T>> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { authorization: `bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.status >= 500 && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
      continue;
    }
    if (!res.ok) {
      throw new Error(`GraphQL: HTTP ${res.status}`);
    }
    return (await res.json()) as GraphqlResponse<T>;
  }
}

type Day = { date: string; count: number };
type RecentRepo = { name: string; description: string | null; url: string; pushedAt: string; language: string | null };
type Stats = {
  memberSince: string;
  contributions: number;
  publicRepos: number;
  activeRepos: number;
  languages: { name: string; share: number }[];
  calendar: Day[];
  recent: RecentRepo[];
};
type RepoMeta = { language: string | null; release: string | null; pushedAt: string; stars: number; archived: boolean };

const PROFILE_QUERY = `query($login: String!, $cursor: String) {
  user(login: $login) {
    createdAt
    contributionsCollection {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
    repositories(ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false, first: 100, after: $cursor, orderBy: {field: PUSHED_AT, direction: DESC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        name description url pushedAt isPrivate
        primaryLanguage { name }
        languages(first: 20) { edges { size node { name } } }
      }
    }
  }
}`;

type ProfilePage = {
  user: {
    createdAt: string;
    contributionsCollection: {
      contributionCalendar: {
        totalContributions: number;
        weeks: { contributionDays: { date: string; contributionCount: number }[] }[];
      };
    };
    repositories: {
      totalCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: {
        name: string;
        description: string | null;
        url: string;
        pushedAt: string;
        isPrivate: boolean;
        primaryLanguage: { name: string } | null;
        languages: { edges: { size: number; node: { name: string } }[] };
      }[];
    };
  } | null;
};

async function fetchStats(now: number): Promise<Stats> {
  const bytes = new Map<string, number>();
  const recent: RecentRepo[] = [];
  let activeRepos = 0;
  let cursor: string | null = null;
  let first: NonNullable<ProfilePage["user"]> | null = null;
  do {
    const body = await graphql<ProfilePage>(PROFILE_QUERY, { login: LOGIN, cursor });
    const user = body.data?.user;
    if (!user) {
      throw new Error(body.errors?.map((e) => e.message).join("; ") || "no user in response");
    }
    first ??= user;
    for (const repo of user.repositories.nodes) {
      if (repo.isPrivate) {
        continue;
      }
      if (now - Date.parse(repo.pushedAt) <= ACTIVE_WINDOW_DAYS * DAY_MS) {
        activeRepos += 1;
      }
      if (recent.length < RECENT_REPOS && !HIDDEN_FROM_RECENT.has(repo.name)) {
        recent.push({
          name: repo.name,
          description: repo.description,
          url: repo.url,
          pushedAt: repo.pushedAt,
          language: repo.primaryLanguage?.name ?? null,
        });
      }
      for (const edge of repo.languages.edges) {
        bytes.set(edge.node.name, (bytes.get(edge.node.name) ?? 0) + edge.size);
      }
    }
    const page = user.repositories.pageInfo;
    cursor = page.hasNextPage ? page.endCursor : null;
  } while (cursor);

  const total = [...bytes.values()].reduce((sum, size) => sum + size, 0);
  const calendar = first.contributionsCollection.contributionCalendar;
  return {
    memberSince: first.createdAt,
    contributions: calendar.totalContributions,
    publicRepos: first.repositories.totalCount,
    activeRepos,
    languages: [...bytes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_LANGUAGES)
      .map(([name, size]) => ({ name, share: total > 0 ? size / total : 0 })),
    calendar: calendar.weeks.flatMap((week) =>
      week.contributionDays.map((day) => ({ date: day.date, count: day.contributionCount })),
    ),
    recent,
  };
}

type RepoNode = {
  isPrivate: boolean;
  isArchived: boolean;
  pushedAt: string;
  stargazerCount: number;
  primaryLanguage: { name: string } | null;
  latestRelease: { tagName: string } | null;
} | null;

async function fetchRepos(keys: string[]): Promise<Map<string, RepoMeta>> {
  const result = new Map<string, RepoMeta>();
  if (keys.length === 0) {
    return result;
  }
  const aliases = keys.map((key, index) => {
    const [owner, name] = key.split("/");
    return `r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
      isPrivate isArchived pushedAt stargazerCount primaryLanguage { name } latestRelease { tagName }
    }`;
  });
  const body = await graphql<Record<string, RepoNode>>(`query {\n${aliases.join("\n")}\n}`);
  for (const error of body.errors ?? []) {
    console.warn(`warn: ${error.path?.join(".") ?? "query"}: ${error.message}`);
  }
  keys.forEach((key, index) => {
    const node = body.data?.[`r${index}`];
    // A personal token can read private repositories: never publish their metadata.
    if (!node || node.isPrivate) {
      return;
    }
    result.set(key, {
      language: node.primaryLanguage?.name ?? null,
      release: node.latestRelease?.tagName ?? null,
      pushedAt: node.pushedAt,
      stars: node.stargazerCount,
      archived: node.isArchived,
    });
  });
  return result;
}

// ---------- drawing ----------

const COLORS = {
  ink: "#111315",
  paper: "#e7e3d8",
  dim: "#cfccc2",
  muted: "#a9a69e",
  rule: "rgba(231,227,216,0.22)",
  signal: "#f26b38",
  teal: "#76b7a8",
  lilac: "#a69ad9",
};
const LANGUAGE_FILLS = [COLORS.signal, COLORS.teal, COLORS.lilac, COLORS.dim, "rgba(231,227,216,0.45)"];
const LEVEL_FILLS = [
  "rgba(231,227,216,0.07)",
  "rgba(242,107,56,0.28)",
  "rgba(242,107,56,0.5)",
  "rgba(242,107,56,0.75)",
  COLORS.signal,
];
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
// Average glyph widths, in em, used to wrap text: SVG has no line wrapping of its own.
const MONO_EM = 0.62;
const SANS_EM = 0.54;

type Layout = {
  name: "desktop" | "phone";
  width: number;
  pad: number;
  label: number;
  body: number;
  title: number;
  hero: number;
  value: number;
  statColumns: number;
  weeks: number;
};

const LAYOUTS: Layout[] = [
  { name: "desktop", width: 840, pad: 28, label: 11, body: 15, title: 21, hero: 44, value: 30, statColumns: 4, weeks: 53 },
  { name: "phone", width: 420, pad: 22, label: 12, body: 17, title: 22, hero: 36, value: 28, statColumns: 2, weeks: 26 },
];

const number = new Intl.NumberFormat("en-US");
const isoDate = (iso: string) => iso.slice(0, 10);

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// A word longer than a line (a domain, a path) is split after its dots,
// slashes or hyphens, so it never runs past the card's edge.
function pieces(word: string, maxChars: number): string[] {
  if (word.length <= maxChars) {
    return [word];
  }
  const result: string[] = [];
  let piece = "";
  for (const part of word.split(/(?<=[./-])/)) {
    if (piece && (piece + part).length > maxChars) {
      result.push(piece);
      piece = "";
    }
    piece += part;
    while (piece.length > maxChars) {
      result.push(piece.slice(0, maxChars));
      piece = piece.slice(maxChars);
    }
  }
  if (piece) {
    result.push(piece);
  }
  return result;
}

function wrap(value: string, maxChars: number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(/\s+/)) {
    const parts = pieces(word, maxChars);
    parts.forEach((part, index) => {
      // Pieces of one split word join without a space.
      const joined = line ? `${line}${index === 0 ? " " : ""}${part}` : part;
      if (line && joined.length > maxChars) {
        lines.push(line);
        line = part;
      } else {
        line = joined;
      }
    });
  }
  if (line) {
    lines.push(line);
  }
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    const last = kept[maxLines - 1];
    kept[maxLines - 1] = `${last.length >= maxChars ? last.slice(0, maxChars - 1).trimEnd() : last}…`;
    return kept;
  }
  return lines;
}

function mono(x: number, y: number, size: number, fill: string, value: string, extra = ""): string {
  return `<text x="${x}" y="${y}" font-family="${MONO}" font-size="${size}" fill="${fill}"${extra}>${escapeXml(value)}</text>`;
}

function sans(x: number, y: number, size: number, fill: string, value: string, extra = ""): string {
  return `<text x="${x}" y="${y}" font-family="${SANS}" font-size="${size}" fill="${fill}"${extra}>${escapeXml(value)}</text>`;
}

function rule(layout: Layout, y: number): string {
  return `<line x1="${layout.pad}" y1="${y}" x2="${layout.width - layout.pad}" y2="${y}" stroke="${COLORS.rule}"/>`;
}

function frame(layout: Layout, height: number, title: string, parts: string[]): string {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${layout.width}" height="${height}" viewBox="0 0 ${layout.width} ${height}" role="img" aria-labelledby="title">`,
    `<title id="title">${escapeXml(title)}</title>`,
    `<rect x="0.5" y="0.5" width="${layout.width - 1}" height="${height - 1}" rx="6" fill="${COLORS.ink}" stroke="${COLORS.rule}"/>`,
    ...parts,
    "</svg>",
    "",
  ].join("\n");
}

// An arrow marks every card that links somewhere, the way the portfolio's links do.
function arrow(layout: Layout, y: number): string {
  return mono(layout.width - layout.pad, y, layout.label + 2, COLORS.muted, "↗", ' text-anchor="end"');
}

type Card = { path: string; alt: string; href?: string; draw: (layout: Layout) => string };

function headerCard(asOf: string): Card {
  const alt = `${profile.name} (@${LOGIN}). ${profile.intro.join(" ")}`;
  return {
    path: "header.svg",
    alt,
    draw: (layout) => {
      const { pad, width } = layout;
      const parts = [
        mono(pad, 40, layout.label, COLORS.signal, `@${LOGIN}`, ' letter-spacing="1"'),
        sans(pad, 40 + layout.hero + 22, layout.hero, COLORS.paper, profile.name, ' font-weight="600" letter-spacing="-1"'),
      ];
      if (layout.name === "desktop") {
        parts.push(mono(width - pad, 40, layout.label, COLORS.muted, "SRE · BACKEND · ALTAMIRA, BR", ' text-anchor="end" letter-spacing="1"'));
      }
      let y = 40 + layout.hero + 22 + 16;
      const maxChars = Math.floor((width - pad * 2) / (layout.body * SANS_EM));
      for (const line of wrap(profile.intro.join(" "), maxChars)) {
        y += layout.body * 1.55;
        parts.push(sans(pad, y, layout.body, COLORS.dim, line));
      }
      y += 26;
      parts.push(rule(layout, y), mono(pad, y + 24, layout.label - 1, COLORS.muted, `UPDATED ${asOf}`, ' letter-spacing="1"'));
      return frame(layout, y + 42, alt, parts);
    },
  };
}

function heatmapLevels(days: Day[]): (count: number) => number {
  const active = days.map((day) => day.count).filter((count) => count > 0).sort((a, b) => a - b);
  const quantile = (q: number) => active[Math.min(active.length - 1, Math.floor(active.length * q))] ?? 0;
  const thresholds = [quantile(0.25), quantile(0.5), quantile(0.75)];
  return (count) => (count === 0 ? 0 : 1 + thresholds.filter((threshold) => count > threshold).length);
}

function signalsAlt(stats: Stats): string {
  const languages = stats.languages.map((language) => `${language.name} ${Math.round(language.share * 100)}%`).join(", ");
  return `Public signals: ${number.format(stats.contributions)} contributions in the last 12 months, `
    + `${number.format(stats.activeRepos)} public repositories pushed in the last 30 days, `
    + `${number.format(stats.publicRepos)} original public repositories, on GitHub since ${stats.memberSince.slice(0, 4)}. `
    + `Code by language: ${languages}.`;
}

function signalsCard(stats: Stats, asOf: string): Card {
  const alt = signalsAlt(stats);
  return {
    path: "signals.svg",
    alt,
    draw: (layout) => {
      const { width, pad } = layout;
      const inner = width - pad * 2;
      const parts = [
        mono(pad, 36, layout.label, COLORS.signal, "PUBLIC SIGNALS", ' letter-spacing="1"'),
        mono(width - pad, 36, layout.label, COLORS.muted, `AS OF ${asOf}`, ' text-anchor="end" letter-spacing="1"'),
        rule(layout, 50),
      ];

      const values = [
        ["CONTRIBUTIONS · 12 MO", number.format(stats.contributions)],
        ["REPOS PUSHED · 30 DAYS", number.format(stats.activeRepos)],
        ["ORIGINAL PUBLIC REPOS", number.format(stats.publicRepos)],
        ["ON GITHUB SINCE", stats.memberSince.slice(0, 4)],
      ];
      const column = inner / layout.statColumns;
      const statRow = 62;
      values.forEach(([label, value], index) => {
        const x = pad + (index % layout.statColumns) * column;
        const y = 76 + Math.floor(index / layout.statColumns) * statRow;
        parts.push(
          mono(x, y, layout.label, COLORS.muted, label, ' letter-spacing="0.6"'),
          sans(x, y + 34, layout.value, COLORS.paper, value, ' font-weight="500"'),
        );
      });
      const statsBottom = 76 + Math.ceil(values.length / layout.statColumns) * statRow - 10;
      parts.push(rule(layout, statsBottom));

      // Heatmap: one column per week, Sunday on top, like GitHub's own graph.
      const level = heatmapLevels(stats.calendar);
      const firstWeekday = stats.calendar.length ? new Date(`${stats.calendar[0].date}T00:00:00Z`).getUTCDay() : 0;
      const totalWeeks = Math.ceil((stats.calendar.length + firstWeekday) / 7);
      const skipWeeks = Math.max(0, totalWeeks - layout.weeks);
      const shownWeeks = totalWeeks - skipWeeks;
      const step = Math.min(14, Math.floor((inner + 3) / shownWeeks));
      const cell = step - 3;
      const left = pad + Math.max(0, Math.floor((inner - (shownWeeks * step - 3)) / 2));
      const top = statsBottom + 38;
      const monthFormat = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
      let lastLabelX = -Infinity;
      const shownDays: Day[] = [];
      stats.calendar.forEach((day, index) => {
        const slot = index + firstWeekday;
        const week = Math.floor(slot / 7) - skipWeeks;
        if (week < 0) {
          return;
        }
        shownDays.push(day);
        const x = left + week * step;
        const y = top + (slot % 7) * step;
        const date = new Date(`${day.date}T00:00:00Z`);
        if (date.getUTCDate() <= 7 && date.getUTCDay() === 0 && x - lastLabelX >= step * 3) {
          parts.push(mono(x, top - 8, layout.label - 1, COLORS.muted, monthFormat.format(date)));
          lastLabelX = x;
        }
        parts.push(
          `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${LEVEL_FILLS[level(day.count)]}"><title>${number.format(day.count)} on ${day.date}</title></rect>`,
        );
      });

      const busiest = shownDays.reduce<Day | null>((best, day) => (!best || day.count > best.count ? day : best), null);
      const activeDays = shownDays.filter((day) => day.count > 0).length;
      const heatmapBottom = top + 7 * step - 3;
      parts.push(mono(pad, heatmapBottom + 20, layout.label, COLORS.muted, `${number.format(activeDays)} ACTIVE DAYS OF ${number.format(shownDays.length)}`));
      if (busiest) {
        parts.push(
          mono(width - pad, heatmapBottom + 20, layout.label, COLORS.muted, `BUSIEST ${busiest.date} (${number.format(busiest.count)})`, ' text-anchor="end"'),
        );
      }
      parts.push(rule(layout, heatmapBottom + 38));

      // Languages: one stacked bar plus a legend that wraps.
      const barY = heatmapBottom + 72;
      const otherShare = Math.max(0, 1 - stats.languages.reduce((sum, language) => sum + language.share, 0));
      const languages = [
        ...stats.languages.map((language, index) => ({ ...language, fill: LANGUAGE_FILLS[index % LANGUAGE_FILLS.length] })),
        ...(otherShare >= 0.01 ? [{ name: "Other", share: otherShare, fill: "rgba(231,227,216,0.18)" }] : []),
      ];
      parts.push(mono(pad, barY - 12, layout.label, COLORS.muted, "CODE IN PUBLIC REPOS, BY LANGUAGE", ' letter-spacing="0.6"'));
      let barX = pad;
      for (const language of languages) {
        const segment = language.share * inner;
        parts.push(`<rect x="${barX}" y="${barY}" width="${segment}" height="8" fill="${language.fill}"/>`);
        barX += segment;
      }
      let legendX = pad;
      let legendY = barY + 30;
      for (const language of languages) {
        const label = `${language.name.toUpperCase()} ${Math.round(language.share * 100)}%`;
        const itemWidth = 14 + label.length * layout.label * MONO_EM;
        if (legendX > pad && legendX + itemWidth > width - pad) {
          legendX = pad;
          legendY += 22;
        }
        parts.push(
          `<rect x="${legendX}" y="${legendY - 8}" width="8" height="8" fill="${language.fill}"/>`,
          mono(legendX + 14, legendY, layout.label, COLORS.paper, label),
        );
        legendX += itemWidth + 18;
      }
      return frame(layout, legendY + 26, alt, parts);
    },
  };
}

function sectionCard(slug: string, label: string, aside: string): Card {
  const alt = `${label}: ${aside}`;
  return {
    path: `section-${slug}.svg`,
    alt,
    draw: (layout) =>
      frame(layout, 52, alt, [
        `<rect x="${layout.pad}" y="21" width="9" height="9" fill="${COLORS.signal}"/>`,
        mono(layout.pad + 20, 30, layout.label + 1, COLORS.paper, label.toUpperCase(), ' letter-spacing="1.5"'),
        mono(layout.width - layout.pad, 30, layout.label, COLORS.muted, aside.toUpperCase(), ' text-anchor="end" letter-spacing="1"'),
      ]),
  };
}

function projectFacts(meta: RepoMeta | undefined): string[] {
  if (!meta) {
    return [];
  }
  const facts: string[] = [];
  if (meta.archived) {
    facts.push("archived");
  }
  if (meta.language) {
    facts.push(meta.language);
  }
  if (meta.release) {
    facts.push(`release ${meta.release}`);
  }
  facts.push(`pushed ${isoDate(meta.pushedAt)}`);
  if (meta.stars >= 5) {
    facts.push(`★ ${number.format(meta.stars)}`);
  }
  return facts;
}

function projectCard(index: number, project: (typeof shipping)[number], meta: RepoMeta | undefined): Card {
  const facts = projectFacts(meta);
  const alt = `${project.name}: ${project.description}${facts.length ? ` (${facts.join(", ")})` : ""}`;
  return {
    path: `projects/${String(index + 1).padStart(2, "0")}-${project.name}.svg`,
    alt,
    href: project.href,
    draw: (layout) => {
      const { pad, width } = layout;
      const parts = [
        sans(pad, 44, layout.title, COLORS.paper, project.name, ' font-weight="600"'),
        arrow(layout, 42),
      ];
      let y = 44 + 8;
      const maxChars = Math.floor((width - pad * 2) / (layout.body * SANS_EM));
      for (const line of wrap(project.description, maxChars)) {
        y += layout.body * 1.55;
        parts.push(sans(pad, y, layout.body, COLORS.dim, line));
      }
      const factLines = wrap(facts.join("  ·  "), Math.floor((width - pad * 2) / (layout.label * MONO_EM)));
      if (factLines.length) {
        y += 14;
        for (const line of factLines) {
          y += layout.label + 8;
          parts.push(mono(pad, y, layout.label, COLORS.teal, line.toUpperCase(), ' letter-spacing="0.6"'));
        }
      }
      return frame(layout, y + 26, alt, parts);
    },
  };
}

function recentCard(index: number, repo: RecentRepo): Card {
  const facts = [repo.language, `pushed ${isoDate(repo.pushedAt)}`].filter((fact): fact is string => Boolean(fact));
  const alt = `${repo.name}${repo.description ? `: ${repo.description}` : ""} (${facts.join(", ")})`;
  return {
    path: `recent/${index + 1}.svg`,
    alt,
    href: repo.url,
    draw: (layout) => {
      const { pad, width } = layout;
      const parts = [
        sans(pad, 34, layout.body + 2, COLORS.paper, repo.name, ' font-weight="600"'),
        arrow(layout, 33),
      ];
      let y = 34;
      if (repo.description) {
        const maxChars = Math.floor((width - pad * 2) / ((layout.body - 1) * SANS_EM));
        for (const line of wrap(repo.description, maxChars, 2)) {
          y += (layout.body - 1) * 1.5;
          parts.push(sans(pad, y, layout.body - 1, COLORS.dim, line));
        }
      }
      y += layout.label + 12;
      parts.push(mono(pad, y, layout.label, COLORS.teal, facts.join("  ·  ").toUpperCase(), ' letter-spacing="0.6"'));
      return frame(layout, y + 20, alt, parts);
    },
  };
}

function linkCard(index: number, link: (typeof links)[number]): Card {
  const alt = `${link.label}: ${link.value}`;
  return {
    path: `links/${index + 1}.svg`,
    alt,
    href: link.href,
    draw: (layout) => {
      const { pad } = layout;
      if (layout.name === "phone") {
        return frame(layout, 72, alt, [
          mono(pad, 28, layout.label, COLORS.muted, link.label.toUpperCase(), ' letter-spacing="1"'),
          sans(pad, 54, layout.body, COLORS.paper, link.value),
          arrow(layout, 42),
        ]);
      }
      return frame(layout, 54, alt, [
        mono(pad, 34, layout.label, COLORS.muted, link.label.toUpperCase(), ' letter-spacing="1"'),
        sans(pad + 170, 35, layout.body, COLORS.paper, link.value),
        arrow(layout, 34),
      ]);
    },
  };
}

// ---------- README ----------

function picture(card: Card): string {
  const phone = `${RAW_BASE}assets/phone/${card.path}`;
  const image = `<picture><source media="(max-width: 600px)" srcset="${phone}"><img src="./assets/${card.path}" width="100%" align="top" alt="${escapeXml(card.alt)}"></picture>`;
  return card.href ? `<a href="${escapeXml(card.href)}">${image}</a>` : image;
}

async function main(): Promise<void> {
  const now = Date.now();
  const asOf = isoDate(new Date(now).toISOString());
  const repoKeys = [...new Set(shipping.flatMap((project) => (project.repo ? [project.repo] : [])))];

  // Fetch everything first, so a failure leaves the committed README untouched.
  const [stats, repos] = await Promise.all([fetchStats(now), fetchRepos(repoKeys)]);

  const cards: Card[] = [
    headerCard(asOf),
    signalsCard(stats, asOf),
    sectionCard("shipping", "Shipping", `${shipping.length} projects`),
    ...shipping.map((project, index) => projectCard(index, project, project.repo ? repos.get(project.repo) : undefined)),
    sectionCard("recent", "Latest public pushes", "from GitHub"),
    ...stats.recent.map((repo, index) => recentCard(index, repo)),
    sectionCard("links", "Also me", `${links.length} links`),
    ...links.map((link, index) => linkCard(index, link)),
  ];

  // Start from an empty assets/ so a removed project leaves no orphan card behind.
  await rm(new URL("assets/", ROOT), { recursive: true, force: true });
  for (const card of cards) {
    for (const layout of LAYOUTS) {
      const file = new URL(`assets/${layout.name === "phone" ? "phone/" : ""}${card.path}`, ROOT);
      await mkdir(new URL("./", file), { recursive: true });
      await writeFile(file, card.draw(layout));
    }
  }

  const readme = [
    "<!-- Generated by scripts/render.ts from src/profile.ts. Edit those, not this file. -->",
    '<p align="center">',
    ...cards.map(picture),
    "</p>",
    "",
    `<p align="center"><img src="${escapeXml(visitCounter.badge)}" alt="Visitas ao perfil"></p>`,
    "",
    `<p align="center"><sub>${escapeXml(visitCounter.note)} Numbers as of ${asOf}, regenerated daily from public GitHub data by <a href="scripts/render.ts"><code>scripts/render.ts</code></a>. Layout after <a href="https://github.com/jdx/jdx">jdx/jdx</a>.</sub></p>`,
    "",
  ].join("\n");
  await writeFile(new URL("README.md", ROOT), readme);
  console.log(`rendered README.md with ${cards.length} cards (${repos.size}/${repoKeys.length} repos)`);
}

await main();
