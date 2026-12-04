import { execFileSync } from "node:child_process";

const SCAN = ["stdin", "--no-banner", "--log-level", "error", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path", "-"];

export function maskSecrets(texts) {
  const findings = findingsIn(texts.join("\n")).map(placedIn(texts));
  if (findings.length === 0) return texts;

  const masked = [...texts];
  // Whole lines are found by position and a verbatim match can span several, so lines go first.
  for (const finding of findings.filter((finding) => !finding.verbatim)) {
    masked[finding.index] = withLinesMasked(masked[finding.index], finding);
  }
  for (const finding of findings.filter((finding) => finding.verbatim)) {
    masked[finding.index] = masked[finding.index].replaceAll(finding.Match, () => maskedMatch(finding));
  }
  return masked;
}

/**
 * Replace only the secret substring inside `Match` so common words like `password`
 * are masked in assignments without rewriting unrelated prose in the same text.
 */
function maskedMatch({ Match, Secret, RuleID }) {
  const at = Match.lastIndexOf(Secret);
  return `${Match.slice(0, at)}[masked: ${RuleID}]${Match.slice(at + Secret.length)}`;
}

/**
 * betterleaks also decodes what it reads (base64, for one), and then its match is the decoded text,
 * which appears nowhere in the original. Such a finding masks its whole lines instead.
 */
function withLinesMasked(text, { firstLine, lastLine, RuleID }) {
  return text.split("\n").map((line, at) => (at >= firstLine && at <= lastLine ? `[masked: ${RuleID}]` : line)).join("\n");
}

/** Which text a finding in the joined texts belongs to, its lines there, and whether its match appears there verbatim. */
function placedIn(texts) {
  const firstLines = [];
  let line = 1;
  for (const text of texts) {
    firstLines.push(line);
    line += text.split("\n").length;
  }
  return (finding) => {
    const index = firstLines.findLastIndex((first) => first <= finding.StartLine);
    return {
      ...finding,
      index,
      firstLine: finding.StartLine - firstLines[index],
      lastLine: Math.max(finding.StartLine, finding.EndLine) - firstLines[index],
      verbatim: Boolean(finding.Secret) && finding.Match.includes(finding.Secret) && texts[index].includes(finding.Match),
    };
  };
}

function findingsIn(text) {
  if (!text.trim()) return [];
  return JSON.parse(scan(text));
}

function scan(text) {
  try {
    return execFileSync("betterleaks", SCAN, {
      input: text,
      encoding: "utf8",
      maxBuffer: 1024 ** 3,
      stdio: ["pipe", "pipe", "ignore"],
      // An ignore file in whatever directory the session happens to be in must not let a secret through.
      cwd: import.meta.dirname,
      env: detectionOnly(process.env),
    });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("betterleaks is not installed, and nothing is logged or stored unmasked; run scripts/setup.sh");
    throw error;
  }
}

/** With these set, betterleaks would send each secret it finds to its provider to see whether it is live. */
function detectionOnly({ BETTERLEAKS_VALIDATE, BETTERLEAKS_ANALYZE, ...env }) {
  return env;
}
