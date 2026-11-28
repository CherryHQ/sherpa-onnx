import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export function computeTag(config) {
  return `win7-runtime-v${config.ortVersion}-sherpa-${config.sherpaVersion}-r${config.runtimeRevision}`;
}

export function shouldPublish(eventName, manualPublish, current, previous) {
  if (eventName === 'workflow_dispatch') return manualPublish === 'true';
  if (eventName !== 'push') return false;
  return (
    !previous ||
    current.ortVersion !== previous.ortVersion ||
    current.onnxruntimeNodeVersion !== previous.onnxruntimeNodeVersion ||
    current.sherpaVersion !== previous.sherpaVersion ||
    current.runtimeRevision !== previous.runtimeRevision
  );
}

async function main() {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const current = JSON.parse(await readFile(new URL('./runtime.json', import.meta.url), 'utf8'));
  let previous;
  if (process.env.GITHUB_EVENT_NAME === 'push' && event.before && !/^0+$/.test(event.before)) {
    const url = `${process.env.GITHUB_API_URL}/repos/${process.env.GITHUB_REPOSITORY}/contents/scripts/cherry-win7-runtime/runtime.json?ref=${encodeURIComponent(event.before)}`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' }
    });
    if (response.ok) {
      const file = await response.json();
      previous = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    } else if (response.status !== 404) {
      throw new Error(`Unable to read previous Win7 runtime configuration: HTTP ${response.status}`);
    }
  }
  const publish = shouldPublish(process.env.GITHUB_EVENT_NAME, process.env.MANUAL_PUBLISH, current, previous);
  await appendFile(process.env.GITHUB_OUTPUT, `publish=${publish}\n`);
  process.stdout.write(`Win7 runtime publication requested (${computeTag(current)}): ${publish}\n`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
