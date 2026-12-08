import { execFileSync } from 'node:child_process';

function validDate(value: string | undefined): Date | undefined {
  if (!value?.trim()) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date;
}

function getVersionDate(): { date: Date; source: 'commit' | 'build'; revision: string | null } {
  const configured = validDate(process.env.FLOWER_SITE_UPDATED_AT);
  const revisionValue = process.env.FLOWER_SITE_REVISION ?? process.env.GITHUB_SHA;
  const configuredRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(revisionValue ?? '') ? revisionValue! : null;
  if (configured && configuredRevision) return { date: configured, source: 'commit', revision: configuredRevision };

  try {
    const [timestamp, revision] = execFileSync('git', ['log', '-1', '--format=%cI%n%H'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 2_000,
      stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    }).trim().split(/\r?\n/);
    const committed = validDate(timestamp);
    if (committed) return { date: configured ?? committed, source: 'commit', revision: configuredRevision ?? revision };
  } catch {
    // Source archives may not include Git. This fallback is evaluated once when
    // the static site is built, never from a visitor's clock or page load.
  }
  return { date: configured ?? new Date(), source: configured ? 'commit' : 'build', revision: configuredRevision };
}

const { date, source, revision } = getVersionDate();
const parts = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(date);
const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(item => item.type === type)?.value ?? '';

export const siteUpdated = {
  datetime: date.toISOString(),
  revision,
  text: `${part('year')}年${part('month')}月${part('day')}日 ${part('hour')}:${part('minute')}`,
  title: source === 'commit'
    ? '本次网站版本的提交时间（北京时间，UTC+8）'
    : '本次网站版本的构建时间（北京时间，UTC+8）',
};
