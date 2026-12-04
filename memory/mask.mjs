import { execFileSync } from "node:child_process";

const SCAN = ["stdin", "--no-banner", "--log-level", "error", "--ignore-gitleaks-allow", "--exit-code", "0", "--report-format", "json", "--report-path", "-"];

/** The texts with every secret betterleaks finds in them replaced by the name of the rule that found it. */
export function maskSecrets(texts) {
  const findings = findingsIn(texts.join("\n"));
  if (findings.length === 0) return texts;

  const owner = ownerOfLine(texts);
  const masked = [...texts];
  for (const finding of findings) {
    const index = owner(finding.StartLine);
    masked[index] = masked[index].replaceAll(finding.Match, maskedMatch(finding));
  }
  return masked;
}

/**
 * A weak password such as `password` is also an ordinary word, so only the match that gave it away
 * is rewritten, and only in the text it was found in.
 */
function maskedMatch({ Match, Secret, RuleID }) {
  const at = Match.lastIndexOf(Secret);
  return `${Match.slice(0, at)}[masked: ${RuleID}]${Match.slice(at + Secret.length)}`;
}

/** Which text a 1-based line of the joined texts belongs to. */
function ownerOfLine(texts) {
  const firstLines = [];
  let line = 1;
  for (const text of texts) {
    firstLines.push(line);
    line += text.split("\n").length;
  }
  return (wanted) => firstLines.findLastIndex((first) => first <= wanted);
}

function findingsIn(text) {
  if (!text.trim()) return [];
  return JSON.parse(scan(text)).filter((finding) => finding.Secret && finding.Match.includes(finding.Secret));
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
