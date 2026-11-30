// Renders README.md and assets/signals.svg from src/README.template.md and
// public GitHub data. Edit the template or this script, never README.md.
//
// Placeholders in the template:
//   {{signals}}          the signals card (assets/signals.svg; assets/signals-phone.svg
//                        under 600px) with a text alternative
//   {{repo owner/name}}  a metadata line for a project (language, release, last push)
//   {{recent}}           the most recently pushed public repositories
//   {{footer}}           when and how the page was generated
//
// Private repositories are never shown, even when the token can read them.
// If fetching fails, nothing is written and the last committed README stays.
//
// Run locally with: GITHUB_TOKEN=$(gh auth token) node scripts/render.ts
import { mkdir, readFile, writeFile } from "node:fs/promises";

const LOGIN = "lucaswilliameufrasio";
const ROOT = new URL("../", import.meta.url);
const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW_DAYS = 30;
const TOP_LANGUAGES = 5;
const RECENT_REPOS = 5;
const HIDDEN_FROM_RECENT = new Set([LOGIN]);
// GitHub resolves <source srcset> only from an absolute URL, as jdx/jdx does.
const PHONE_SVG_URL = `https://github.com/${LOGIN}/${LOGIN}/raw/master/assets/signals-phone.svg`;

const token = process.env.GITHUB_TOKEN;
if (!token) {
  throw new Error("GITHUB_TOKEN is required (locally: GITHUB_TOKEN=$(gh auth token) node scripts/render.ts)");
}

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

// ---------- data ----------

type Day = { date: string; count: number };
type RecentRepo = { name: string; description: string | null; url: string; pushedAt: string; language: string | null };
type Profile = {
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

async function fetchProfile(now: number): Promise<Profile> {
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

// ---------- formatting ----------

const number = new Intl.NumberFormat("en-US");
const isoDate = (iso: string) => iso.slice(0, 10);

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function escapeMarkdown(value: string): string {
  return value.replace(/[\\`*_[\]<>|]/g, (char) => `\\${char}`);
}

// ---------- signals card ----------

const COLORS = {
  ink: "#111315",
  paper: "#e7e3d8",
  muted: "#a9a69e",
  rule: "rgba(231,227,216,0.22)",
  signal: "#f26b38",
  teal: "#76b7a8",
  lilac: "#a69ad9",
};
const LANGUAGE_FILLS = [COLORS.signal, COLORS.teal, COLORS.lilac, "#cfccc2", "rgba(231,227,216,0.45)"];
const LEVEL_FILLS = [
  "rgba(231,227,216,0.07)",
  "rgba(242,107,56,0.28)",
  "rgba(242,107,56,0.5)",
  "rgba(242,107,56,0.75)",
  COLORS.signal,
];
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";

function heatmapLevels(days: Day[]): (count: number) => number {
  const active = days.map((day) => day.count).filter((count) => count > 0).sort((a, b) => a - b);
  const quantile = (q: number) => active[Math.min(active.length - 1, Math.floor(active.length * q))] ?? 0;
  const thresholds = [quantile(0.25), quantile(0.5), quantile(0.75)];
  return (count) => (count === 0 ? 0 : 1 + thresholds.filter((threshold) => count > threshold).length);
}

type Layout = {
  width: number;
  statColumns: number;
  weeks: number;
  label: number;
  value: number;
};

// Desktop shows the whole year in one row of stats; the phone card is drawn
// narrower with bigger type, two stats per row and the last six months.
const DESKTOP: Layout = { width: 840, statColumns: 4, weeks: 53, label: 10, value: 30 };
const PHONE: Layout = { width: 420, statColumns: 2, weeks: 26, label: 11, value: 28 };

function renderSvg(profile: Profile, asOf: string, layout: Layout): string {
  const { width } = layout;
  const pad = 24;
  const inner = width - pad * 2;
  const parts: string[] = [];
  const text = (x: number, y: number, size: number, fill: string, value: string, extra = "") =>
    `<text x="${x}" y="${y}" font-family="${MONO}" font-size="${size}" fill="${fill}"${extra}>${escapeXml(value)}</text>`;
  const rule = (y: number) => `<line x1="${pad}" y1="${y}" x2="${width - pad}" y2="${y}" stroke="${COLORS.rule}"/>`;

  parts.push(
    text(pad, 36, layout.label, COLORS.signal, "PUBLIC SIGNALS", ' letter-spacing="1"'),
    text(width - pad, 36, layout.label, COLORS.muted, `AS OF ${asOf}`, ' text-anchor="end" letter-spacing="1"'),
    rule(50),
  );

  const stats = [
    ["CONTRIBUTIONS · 12 MO", number.format(profile.contributions)],
    ["REPOS PUSHED · 30 DAYS", number.format(profile.activeRepos)],
    ["ORIGINAL PUBLIC REPOS", number.format(profile.publicRepos)],
    ["ON GITHUB SINCE", profile.memberSince.slice(0, 4)],
  ];
  const column = inner / layout.statColumns;
  const statRow = 62;
  stats.forEach(([label, value], index) => {
    const x = pad + (index % layout.statColumns) * column;
    const y = 76 + Math.floor(index / layout.statColumns) * statRow;
    parts.push(
      text(x, y, layout.label, COLORS.muted, label, ' letter-spacing="0.6"'),
      `<text x="${x}" y="${y + 34}" font-family="${SANS}" font-size="${layout.value}" font-weight="500" fill="${COLORS.paper}">${escapeXml(value)}</text>`,
    );
  });
  const statsBottom = 76 + Math.ceil(stats.length / layout.statColumns) * statRow - 10;
  parts.push(rule(statsBottom));

  // Heatmap: one column per week, Sunday on top, like GitHub's own graph.
  const level = heatmapLevels(profile.calendar);
  const firstWeekday = profile.calendar.length ? new Date(`${profile.calendar[0].date}T00:00:00Z`).getUTCDay() : 0;
  const totalWeeks = Math.ceil((profile.calendar.length + firstWeekday) / 7);
  const skipWeeks = Math.max(0, totalWeeks - layout.weeks);
  const shownWeeks = totalWeeks - skipWeeks;
  const step = Math.min(14, Math.floor((inner + 3) / shownWeeks));
  const cell = step - 3;
  const left = pad + Math.max(0, Math.floor((inner - (shownWeeks * step - 3)) / 2));
  const top = statsBottom + 38;
  const monthFormat = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
  let lastLabelX = -Infinity;
  const shownDays: Day[] = [];
  profile.calendar.forEach((day, index) => {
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
      parts.push(text(x, top - 8, layout.label - 1, COLORS.muted, monthFormat.format(date)));
      lastLabelX = x;
    }
    parts.push(
      `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" fill="${LEVEL_FILLS[level(day.count)]}"><title>${number.format(day.count)} on ${day.date}</title></rect>`,
    );
  });

  const busiest = shownDays.reduce<Day | null>((best, day) => (!best || day.count > best.count ? day : best), null);
  const activeDays = shownDays.filter((day) => day.count > 0).length;
  const heatmapBottom = top + 7 * step - 3;
  parts.push(
    text(pad, heatmapBottom + 20, layout.label, COLORS.muted, `${number.format(activeDays)} ACTIVE DAYS OF ${number.format(shownDays.length)}`),
  );
  if (busiest) {
    parts.push(
      text(width - pad, heatmapBottom + 20, layout.label, COLORS.muted, `BUSIEST ${busiest.date} (${number.format(busiest.count)})`, ' text-anchor="end"'),
    );
  }
  parts.push(rule(heatmapBottom + 38));

  // Languages: one stacked bar plus a legend that wraps.
  const barY = heatmapBottom + 72;
  const otherShare = Math.max(0, 1 - profile.languages.reduce((sum, language) => sum + language.share, 0));
  const languages = [
    ...profile.languages.map((language, index) => ({ ...language, fill: LANGUAGE_FILLS[index % LANGUAGE_FILLS.length] })),
    ...(otherShare >= 0.01 ? [{ name: "Other", share: otherShare, fill: "rgba(231,227,216,0.18)" }] : []),
  ];
  parts.push(text(pad, barY - 12, layout.label, COLORS.muted, "CODE IN PUBLIC REPOS, BY LANGUAGE", ' letter-spacing="0.6"'));
  let barX = pad;
  for (const language of languages) {
    const segment = language.share * inner;
    parts.push(`<rect x="${barX}" y="${barY}" width="${segment}" height="8" fill="${language.fill}"/>`);
    barX += segment;
  }
  const charWidth = layout.label * 0.62;
  let legendX = pad;
  let legendY = barY + 30;
  for (const language of languages) {
    const label = `${language.name.toUpperCase()} ${Math.round(language.share * 100)}%`;
    const itemWidth = 14 + label.length * charWidth;
    if (legendX > pad && legendX + itemWidth > width - pad) {
      legendX = pad;
      legendY += 22;
    }
    parts.push(
      `<rect x="${legendX}" y="${legendY - 8}" width="8" height="8" fill="${language.fill}"/>`,
      text(legendX + 14, legendY, layout.label, COLORS.paper, label),
    );
    legendX += itemWidth + 18;
  }

  const height = legendY + 26;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title">`,
    `<title id="title">${escapeXml(signalsAlt(profile))}</title>`,
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6" fill="${COLORS.ink}" stroke="${COLORS.rule}"/>`,
    ...parts,
    "</svg>",
    "",
  ].join("\n");
}

function signalsAlt(profile: Profile): string {
  const languages = profile.languages.map((language) => `${language.name} ${Math.round(language.share * 100)}%`).join(", ");
  return `${number.format(profile.contributions)} contributions in the last 12 months, `
    + `${number.format(profile.activeRepos)} public repositories pushed in the last 30 days, `
    + `${number.format(profile.publicRepos)} original public repositories, on GitHub since ${profile.memberSince.slice(0, 4)}. `
    + `Code by language: ${languages}.`;
}

// ---------- README ----------

function repoLine(meta: RepoMeta | undefined): string {
  if (!meta) {
    return "";
  }
  const facts: string[] = [];
  if (meta.archived) {
    facts.push("archived");
  }
  if (meta.language) {
    facts.push(meta.language);
  }
  if (meta.release) {
    facts.push(`release ${escapeMarkdown(meta.release)}`);
  }
  facts.push(`pushed ${isoDate(meta.pushedAt)}`);
  if (meta.stars >= 5) {
    facts.push(`★ ${number.format(meta.stars)}`);
  }
  return `<br><sub>${facts.join(" · ")}</sub>`;
}

function recentList(recent: RecentRepo[]): string {
  return recent
    .map((repo) => {
      const facts = [repo.language, `pushed ${isoDate(repo.pushedAt)}`].filter(Boolean).join(" · ");
      const description = repo.description ? ` — ${escapeMarkdown(repo.description)}` : "";
      return `- **[${escapeMarkdown(repo.name)}](${repo.url})**${description}<br><sub>${facts}</sub>`;
    })
    .join("\n");
}

async function main(): Promise<void> {
  const now = Date.now();
  const template = await readFile(new URL("src/README.template.md", ROOT), "utf8");
  const repoKeys = [...template.matchAll(/\{\{repo ([^}\s]+)\}\}/g)].map((match) => match[1]);

  const [profile, repos] = await Promise.all([fetchProfile(now), fetchRepos([...new Set(repoKeys)])]);
  const asOf = isoDate(new Date(now).toISOString());

  const readme = [
    "<!-- Generated by scripts/render.ts from src/README.template.md. Edit those, not this file. -->",
    template
      .replace(
        "{{signals}}",
        `<picture><source media="(max-width: 600px)" srcset="${PHONE_SVG_URL}">`
          + `<img src="./assets/signals.svg" width="100%" alt="${escapeXml(signalsAlt(profile))}"></picture>`,
      )
      .replace(/\{\{repo ([^}\s]+)\}\}/g, (_, key: string) => repoLine(repos.get(key)))
      .replace("{{recent}}", recentList(profile.recent))
      .replace(
        "{{footer}}",
        `<sub>Numbers as of ${asOf}, regenerated daily from public GitHub data by [scripts/render.ts](scripts/render.ts).</sub>`,
      ),
  ].join("\n");

  const leftover = /\{\{[^}]+\}\}/.exec(readme);
  if (leftover) {
    throw new Error(`unknown placeholder ${leftover[0]}`);
  }

  await mkdir(new URL("assets/", ROOT), { recursive: true });
  await writeFile(new URL("assets/signals.svg", ROOT), renderSvg(profile, asOf, DESKTOP));
  await writeFile(new URL("assets/signals-phone.svg", ROOT), renderSvg(profile, asOf, PHONE));
  await writeFile(new URL("README.md", ROOT), readme);
  console.log(`rendered README.md (${repos.size}/${new Set(repoKeys).size} repos) and assets/signals*.svg`);
}

await main();
